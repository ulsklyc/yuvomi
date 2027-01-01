/**
 * Einstellungen: Wandtabletts (#1208, entschieden in #913)
 *
 * Ein Display anlegen, ihm einen Kopplungscode ausstellen, sein Geraet
 * widerrufen, ein widerrufenes Geraet entfernen. Die Seite ist bewusst duenn - die ganze Entscheidung liegt im
 * Server, hier steht nur, was ein Mensch davon sieht.
 *
 * DER CODE STEHT GENAU EINMAL AUF DEM SCHIRM, wie der Klartext eines
 * API-Tokens. Er wandert nicht in die Liste und ueberlebt kein Neuladen: der
 * Server verwahrt nur seinen Hash, es gibt ihn danach schlicht nicht mehr.
 * Wer ihn verpasst, stellt einen neuen aus - und der entwertet den alten.
 */

import { html, nothing } from 'lit-html';
import { api, auth } from '/api.js';
import { formatUnit, getLocale, t } from '/i18n.js';
import { nightHourOptions } from '/settings/night-hour-options.ts';
import { dateTimeText } from '/utils/date-format.ts';
import { hintFoldMarkup } from '/utils/fold-markup.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { rowActionHtml, rowMenuHtml } from '/utils/row-action.ts';
import { confirmModal } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { createRetryState, settingRowTemplate, settingSwitchRowTemplate } from '/settings/components.ts';
import { DISPLAY_DEVICE_DEFAULTS, DISPLAY_IDLE_STEPS, normalizeDisplayDeviceSettings } from '/shared/display-device-settings.ts';
import { errorSentence, isAlreadyDeleted, isGone, loadErrorSentence } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';

type DisplayDevice = {
  id: number;
  label?: string | null;
  last_seen_at?: string | null;
  revoked_at?: string | null;
};
type Display = {
  id: number;
  display_name?: string | null;
  devices?: DisplayDevice[] | null;
  device_settings?: Record<string, unknown> | null;
  show_screensaver?: boolean;
  has_custom_overview?: boolean;
};
type ErrorBox = Pick<HTMLElement, 'textContent' | 'hidden'>;
type EventList = { addEventListener(type: string, listener: (event: Event) => unknown): void };
type ApiError = { status?: number; data?: { reason?: string } };

function formatSeen(value: string | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return dateTimeText(date);
}

function showError(element: ErrorBox | null, message: string | null | undefined) {
  if (!element) return;
  element.textContent = message || t('common.errorGeneric');
  element.hidden = false;
}

function clearError(element: ErrorBox | null) {
  if (!element) return;
  element.textContent = '';
  element.hidden = true;
}

/**
 * Der Code in zwei Gruppen zu fuenf. Nur Darstellung - der Server normalisiert
 * Leerzeichen und Bindestriche weg, damit ein abgetippter Code mit oder ohne
 * Trennung passt.
 */
function groupCode(code: string) {
  return `${code.slice(0, 5)} ${code.slice(5)}`.trim();
}

/**
 * Ein Geraet in einer Zeile.
 *
 * „ZULETZT GESEHEN" IST DIE GANZE BEGRUENDUNG DES KNOPFS DANEBEN. Ohne sie
 * waere „Widerrufen" eine Frage ins Dunkle: welches der beiden Tabletts ist
 * das? Ein Geraet, das seit Wochen nichts mehr gesagt hat, ist die Antwort.
 */
function renderDevice(display: Display, device: DisplayDevice) {
  const seen = formatSeen(device.last_seen_at);
  const revoked = formatSeen(device.revoked_at);
  const label = device.label || t('settings.displayDeviceUnnamed');
  const meta = revoked
    ? t('settings.displayDeviceRevokedAt', { when: revoked })
    : (seen ? t('settings.displayDeviceLastSeen', { when: seen }) : t('settings.displayDeviceNeverSeen'));
  const action = !revoked
    ? rowActionHtml({
      icon: 'ban',
      // The tablet, not the device: only one device of a tablet is active, its label may repeat (#3699).
      label: t('settings.displayRevokeNamed', { name: display.display_name }),
      attrs: { 'data-display-revoke': display.id, 'data-device': device.id, 'data-name': display.display_name },
    })
    : rowMenuHtml({
      id: `display-device-menu-${display.id}-${device.id}`,
      label: t('common.moreActionsNamed', { name: label }),
      items: [{
        action: 'remove-display-device',
        icon: 'trash-2',
        danger: true,
        label: t('settings.displayRemoveDevice'),
        attrs: { 'data-display-remove-device': display.id, 'data-device': device.id },
      }],
    });
  return html`
    <li class="settings-member">
      <div class="settings-member__info">
        <span class="settings-member__name">${label}</span>
        <span class="settings-member__meta">${meta}</span>
      </div>
      ${foreign(action)}
    </li>`;
}

function renderDeviceSettings(display: Display) {
  const settings = normalizeDisplayDeviceSettings(display.device_settings) ?? DISPLAY_DEVICE_DEFAULTS;
  const prefix = `display-options-${display.id}`;
  const hours = (name: string, label: string, selected: number, other: number) => html`<select class="form-input" name="${name}" aria-label="${label}">${foreign(nightHourOptions(selected, other))}</select>`;
  return html`<form class="settings-form" id="${prefix}-form" data-display-device-settings="${display.id}" data-name="${display.display_name}" novalidate>
    <p class="form-hint">${t('settings.displayDeviceSettingsHint')}</p>
    ${display.device_settings ? nothing : html`<p class="form-hint" data-display-local-hint>${t('settings.displayDeviceSettingsLocal')}</p>`}
    <div class="row-divided settings-group">
      ${settingRowTemplate({
        label: t('settings.nightHoursLabel'), labelId: `${prefix}-night-label`,
        control: html`<span class="form-composite" role="group" aria-labelledby="${prefix}-night-label">
          ${hours('night_from', t('settings.nightHoursFrom'), settings.night_from, settings.night_until)}
          <span class="form-composite__sep" aria-hidden="true">-</span>
          ${hours('night_until', t('settings.nightHoursUntil'), settings.night_until, settings.night_from)}
        </span>`,
      })}
      ${settingRowTemplate({
        label: t('settings.screensaverIdleLabel'), labelFor: `${prefix}-idle`,
        control: html`<select class="form-input" id="${prefix}-idle" name="idle_seconds">${DISPLAY_IDLE_STEPS
          .map((seconds) => html`<option value="${seconds}" ?selected=${seconds === settings.idle_seconds}>${seconds ? formatUnit(seconds / 60, 'minute', { unitDisplay: 'long' }) : t('settings.screensaverIdleNever')}</option>`)}</select>`,
      })}
      ${settingSwitchRowTemplate({
        label: t('settings.screensaverNightOnlyLabel'), checked: settings.night_only,
        attrs: { id: `${prefix}-night-only`, name: 'night_only' },
      })}
      ${settingSwitchRowTemplate({
        label: t('settings.screensaverClockLabel'), checked: settings.show_clock,
        attrs: { id: `${prefix}-clock`, name: 'show_clock' },
      })}
      ${settingSwitchRowTemplate({
        label: t('settings.screensaverCoverLabel'), checked: settings.cover_photo,
        attrs: { id: `${prefix}-cover`, name: 'cover_photo' },
      })}
    </div>
    <p class="form-hint" role="status" aria-live="polite" data-display-settings-status></p>
    <div class="settings-form-actions"><button class="btn btn--primary" type="submit">${t('common.save')}</button></div>
  </form>`;
}

/** The two night boundaries cannot select the same hour. */
function syncNightOptions(form: HTMLFormElement) {
  const from = form.querySelector<HTMLSelectElement>('[name="night_from"]');
  const until = form.querySelector<HTMLSelectElement>('[name="night_until"]');
  if (!from || !until) return;
  for (const [select, other] of [[from, until], [until, from]]) {
    for (const option of select.options) option.disabled = option.value === other.value;
  }
}

/**
 * `onGone`: ein zweiter Admin hat das Tablett inzwischen geloescht (#1909).
 * Die Seite laedt dann die Liste nach, statt eine Karte stehen zu lassen, die
 * es nicht mehr gibt.
 */
export function bindDisplayDeviceSettings(list: EventList, { onGone }: { onGone?: (err: unknown) => void } = {}) {
  list.addEventListener('submit', async event => {
    const form = (event.target as Element).closest?.<HTMLFormElement>('[data-display-device-settings]');
    if (!form) return;
    event.preventDefault();
    if (form.dataset.saving === 'true' || reportFieldErrors(constraintErrors(form))) return;
    const field: (name: string) => HTMLInputElement = name => form.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
    const settings = normalizeDisplayDeviceSettings({
      night_from:Number(field('night_from').value), night_until:Number(field('night_until').value),
      idle_seconds:Number(field('idle_seconds').value), show_clock:field('show_clock').checked, cover_photo:field('cover_photo').checked,
      night_only:field('night_only').checked,
    });
    const status = form.querySelector<HTMLElement>('[data-display-settings-status]')!;
    if (!settings) { status.textContent = t('common.invalidInput'); return; }
    const controls = form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input, select, button');
    form.dataset.saving = 'true';
    for (const control of controls) control.disabled = true;
    status.textContent = '';
    try {
      await api.patch(`/displays/${form.dataset.displayDeviceSettings}`, {device_settings:settings});
      form.querySelector('[data-display-local-hint]')?.remove();
      status.textContent = t('common.savedNamed', {name:form.dataset.name});
    } catch (error) {
      status.textContent = errorSentence(error);
      if (isGone(error)) onGone?.(error);
    }
    finally {
      form.dataset.saving = 'false';
      for (const control of controls) control.disabled = false;
    }
  });
}

/**
 * A tablet with its devices and settings. Exported so test:display-screensaver-switch can read the real card.
 *
 * Whether it shows the photo screensaver (#1766) an administrator decides here, per tablet and off by
 * default: a display changes no settings itself, and the server bars the photos at the gate. The row
 * lies in the card already, so its group is `row-divided`, not a carrier - that would be a card in the
 * card (DESIGN.md, "Folge gleichartiger Zeilen"); `settings-group` only gives it the grid of the row.
 */
export function renderDisplay(display: Display) {
  const devices = display.devices || [];
  return html`
    <li class="settings-card" data-display="${display.id}">
      <h2 class="settings-card__title">${display.display_name}</h2>
      <p class="form-hint">${t(devices.some((d) => !d.revoked_at) ? 'settings.displayPaired' : 'settings.displayNotPaired')}</p>
      <ul class="settings-members row-divided">
        ${devices.map((device) => renderDevice(display, device))}
      </ul>
      <div class="row-divided settings-group">
      ${settingRowTemplate({
        label: t('settings.displayOverviewLabel'),
        description: t(display.has_custom_overview ? 'settings.displayOverviewCustom' : 'settings.displayOverviewDefault'),
        descriptionId: `display-overview-state-${display.id}`,
        control: html`<a class="btn btn--secondary btn--sm" href="/?display-overview=${display.id}"
          data-display-overview="${display.id}"
          aria-describedby="display-overview-state-${display.id}">${t('settings.displayOverviewCustomize')}</a>`,
      })}
      ${settingSwitchRowTemplate({
        label: t('settings.displayScreensaverLabel'),
        checked: display.show_screensaver === true,
        icon: 'image',
        description: t('settings.displayScreensaverHint'),
        descriptionId: `display-screensaver-hint-${display.id}`,
        attrs: {
          id: `display-screensaver-${display.id}`,
          'data-display-screensaver': display.id,
          'data-name': display.display_name,
        },
      })}
      </div>
      ${renderDeviceSettings(display)}
      <div class="settings-token-output" data-display-code="${display.id}" hidden>
        <p class="form-label">${t('settings.displayPairingCodeLabel')}</p>
        <p class="settings-token-output__row"><code data-display-code-value="${display.id}"></code></p>
        <p class="form-hint">${t('settings.displayPairingCodeHint')}</p>
      </div>
      <div class="settings-actions">
        <button type="button" class="btn btn--secondary btn--sm" data-display-pair="${display.id}">
          ${t('settings.displayIssueCode')}
        </button>
        <button type="button" class="btn btn--ghost btn--sm" data-display-delete="${display.id}"
                data-name="${display.display_name}">
          ${t('settings.displayDelete')}
        </button>
      </div>
    </li>`;
}

function renderList(container: HTMLElement, displays: Display[]) {
  const list = container.querySelector('#display-list');
  if (!list) return;
  draw(list, displays.length
    ? html`${displays.map(renderDisplay)}`
    : html`<li class="form-hint">${t('settings.displayEmpty')}</li>`);
}

function renderPage(container: HTMLElement) {
  draw(container, html`
    <section class="settings-section">
      ${/* NO heading of its own: the shell sets the title of the leaf above it, and an <h2> with the
           same word would be that title once more (test:typography). */ ''}
      <div class="settings-card">
        ${/* The areas (#1808) come with the list: which ones a tablet shows only the server knows
             (DISPLAY_SCOPES). At the end the way to the wall mode of this device (R22, D13). */ ''}
        ${hintFoldMarkup({
          lead: t('settings.displaysLead'),
          more: html`<p class="form-hint">${t('settings.displaysMore')}</p>
            <p class="form-hint" id="display-areas-hint" hidden></p>
            <p class="form-hint" id="display-wall-mode">${t('settings.displaysWallModeLinkHint')}
              <a href="/settings/personal/device" id="display-wall-mode-link">${t('settings.pageDevice')}</a></p>`,
        })}
        ${/* Der Weg des Tabletts, bevor es einen Code gibt (#2294). Es koppelt
             unter /pair, einer oeffentlichen Route, nicht ueber die
             Anmeldeseite - bei reinem OIDC-Login gaebe es dort nicht einmal
             ein Passwortfeld. Deshalb steht die Adresse mit dem eigenen
             Ursprung sichtbar vor der Liste, nicht im Aufklapper und nicht
             erst neben einem frischen Code. Dieselbe Ziffernliste wie die
             Google-Einrichtung (settings-provider__steps). */ ''}
        <ol class="settings-provider__steps" id="display-pair-steps">
          <li>${t('settings.displayPairStepCode')}</li>
          <li>${t('settings.displayPairStepOpen')}
            <code id="display-pair-address" dir="ltr">${window.location.origin}/pair</code></li>
        </ol>
        <ul class="settings-cards" id="display-list"></ul>
        <form id="display-form" class="settings-form" autocomplete="off" novalidate>
          ${/* displayDeviceNameLabel, NICHT displayNameLabel: der zweite heisst
               "Anzeigename" - der Name eines MENSCHEN (admin-family.ts,
               personal-account.ts). Eine Zeile der Gruppe (R19, B7). */ ''}
          <div class="row-carrier settings-group">
            ${settingRowTemplate({
              label: t('settings.displayDeviceNameLabel'), labelFor: 'display-name',
              description: t('settings.displayDeviceNameHint'), descriptionId: 'display-name-hint',
              control: html`<input class="form-input" type="text" id="display-name" maxlength="128" required aria-describedby="display-name-hint" />`,
            })}
          </div>
          <div id="display-error" class="form-error" role="alert" hidden></div>
          <div class="settings-form-actions">
            <button type="submit" class="btn btn--primary">${t('settings.displayCreate')}</button>
          </div>
        </form>
      </div>
    </section>
  `);
}

/**
 * Die Bereiche eines Displays als Satz (#1808).
 *
 * Die Namen sind die der Scope-Module, wie sie der API-Zugriff nebenan nennt
 * (`settings.apiTokenScopeModules.*`) - dieselben Schluessel, die der Server
 * liefert, also keine zweite Zuordnung. Dass es zu jedem Bereich in jeder
 * Sprache einen Namen gibt, haelt `test:display-account` fest. Ohne Liste (alte
 * Antwort aus dem Cache) bleibt der Absatz aus, statt einen halben Satz zu zeigen.
 */
function displayAreasText(modules: string[] | null | undefined) {
  const names = (Array.isArray(modules) ? modules : [])
    .map((key) => t(`settings.apiTokenScopeModules.${key}`));
  if (!names.length) return '';
  const areas = new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(names);
  return t('settings.displaysAreasHint', { areas });
}

function renderAreasHint(container: HTMLElement, modules: string[] | null | undefined) {
  const hint = container.querySelector<HTMLElement>('#display-areas-hint');
  if (!hint) return;
  const text = displayAreasText(modules);
  hint.textContent = text;
  hint.hidden = !text;
}

/**
 * Jedes Laden bekommt eine Nummer, `drawn` ist die juengste, die schon
 * gezeichnet hat. Ein aelteres zeichnet danach nichts mehr, weder seine Liste noch
 * seinen Fehler: sonst nimmt ein spaeter neuer Versuch das eben angelegte Tablett
 * samt Kopplungscode wieder weg. Verglichen wird mit dem GEZEICHNETEN Stand, nicht
 * mit dem zuletzt begonnenen Laden: scheitert dieses, gilt das aeltere weiter.
 * Gezaehlt wird je Container: ein Laden der schon verlassenen Seite darf der neu
 * geoeffneten ihre Antwort nicht nehmen.
 */
const loads = new WeakMap<HTMLElement, { last: number; drawn: number }>();

function loadsOf(container: HTMLElement) {
  let state = loads.get(container);
  if (!state) loads.set(container, state = { last: 0, drawn: 0 });
  return state;
}

async function reload(container: HTMLElement, generation = ++loadsOf(container).last) {
  const res = await api.get('/displays');
  const displays: Display[] = res.data ?? [];
  const state = loadsOf(container);
  if (generation < state.drawn) return displays;
  state.drawn = generation;
  renderAreasHint(container, res.area_modules);
  renderList(container, displays);
  return displays;
}

/**
 * Das erste Laden und jeder neue Versuch. Scheitert es, sagt die Liste warum und
 * bietet den naechsten Versuch an: "noch kein Wandtablett" waere eine Auskunft,
 * die niemand hat (#3431).
 */
async function load(container: HTMLElement): Promise<void> {
  const generation = ++loadsOf(container).last;
  try {
    await reload(container, generation);
  } catch (err) {
    if (generation < loadsOf(container).drawn) return;
    const list = container.querySelector('#display-list');
    // The list is a <ul>, so the box stands in an entry.
    if (list) {
      draw(list, html`<li>${createRetryState({
        message: loadErrorSentence(err) ?? t('common.errorGeneric'),
        onRetry: () => load(container),
      })}</li>`);
    }
  }
}

/**
 * Welche Code-Anfrage je Display die juengste ist. Eine Antwort, deren Nummer
 * nicht mehr stimmt, wurde ueberholt und darf nichts mehr schreiben.
 */
const pairTickets = new Map();

/**
 * Der Schalter "Foto-Bildschirmschoner zeigen" je Display (#1766). Er wirkt
 * sofort wie jeder Schalter in den Einstellungen. Scheitert die Anfrage,
 * springt er zurueck - sonst zeigte die Liste einen Zustand, den der Server
 * nicht hat. Exported so test:display-screensaver-switch can drive the real
 * handler.
 */
export function bindDisplayScreensaverSwitches(list: EventList, errorEl: ErrorBox | null, { onGone }: { onGone?: (err: unknown) => void } = {}) {
  list.addEventListener('change', async (event) => {
    const form = (event.target as Element).closest?.<HTMLFormElement>('[data-display-device-settings]');
    if (form) { syncNightOptions(form); return; }
    const toggle = (event.target as Element).closest?.<HTMLInputElement>('[data-display-screensaver]');
    if (!toggle) return;
    clearError(errorEl);
    const on = toggle.checked;
    toggle.disabled = true;
    try {
      await api.patch(`/displays/${toggle.dataset.displayScreensaver}`, { show_screensaver: on });
      showToast(
        t(on ? 'settings.displayScreensaverOn' : 'settings.displayScreensaverOff', { name: toggle.dataset.name }),
        'success',
      );
    } catch (err) {
      toggle.checked = !on;
      showError(errorEl, errorSentence(err));
      if (isGone(err)) onGone?.(err);
    } finally {
      toggle.disabled = false;
    }
  });
}

function bindEvents(container: HTMLElement) {
  const form = container.querySelector<HTMLFormElement>('#display-form');
  const list = container.querySelector<HTMLElement>('#display-list');
  const errorEl = container.querySelector<HTMLElement>('#display-error');
  if (!form || !list) return;

  // EIN ZWEITER ADMIN WAR SCHNELLER (#1909): das Tablett oder sein Geraet gibt
  // es nicht mehr. Der Satz steht schon (errorSentence), die Liste zeigt danach
  // den Stand des Servers - der Satz selbst raet deshalb nicht zum Neuladen.
  const reloadGone = async () => {
    try {
      await reload(container);
    } catch (err) {
      showError(errorEl, loadErrorSentence(err));
    }
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError(errorEl);
    // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des Markups melden sich am Feld (constraintErrors, components/form-feedback.ts).
    if (reportFieldErrors(constraintErrors(form))) return;
    const input = container.querySelector<HTMLInputElement>('#display-name')!;
    const name = input.value.trim();
    if (!name) return;
    const btn = form.querySelector<HTMLButtonElement>('[type=submit]')!;
    btn.disabled = true;
    try {
      await api.post('/displays', { display_name: name });
      // DAS ERSTE DISPLAY MACHT AUS EINEM EIN-PERSONEN-HAUSHALT EINEN MIT
      // MITLESER. `othersCanRead` entscheidet, ob Aufgaben und Kalender ihre
      // Sichtbarkeitsfelder ueberhaupt zeigen; der Wert kommt aus /auth/me und
      // liegt im Speicher. Ohne dieses Nachholen blieben die Felder bis zum
      // naechsten vollen Laden verborgen, und alles, was in derselben Sitzung
      // noch entsteht, waere "fuer alle" - also lesbar fuer das Tablett, das
      // gerade erst angelegt wurde. Rechteaenderungen holen den Wert aus
      // demselben Grund nach (admin-permissions.ts).
      await auth.me().catch(() => {});
      input.value = '';
      await reloadAfterSave(() => reload(container));
    } catch (err) {
      showError(errorEl, errorSentence(err));
    } finally {
      btn.disabled = false;
    }
  });

  installPopoverMenus(list);
  bindDisplayScreensaverSwitches(list, errorEl, { onGone: reloadGone });
  bindDisplayDeviceSettings(list, { onGone: (err) => { showError(errorEl, errorSentence(err)); reloadGone(); } });

  list.addEventListener('click', async (event) => {
    const pair = (event.target as Element).closest<HTMLButtonElement>('[data-display-pair]');
    if (pair) {
      // ZWEI KLICKS DUERFEN NICHT ZWEI CODES ANFRAGEN. Der Server entwertet
      // beim Ausstellen jeden aelteren Code - kommen die Antworten in der
      // anderen Reihenfolge zurueck als die Anfragen hinausgingen, steht am
      // Ende der ALTE, laengst ungueltige Code auf dem Schirm, und das Tablett
      // bekommt darauf beharrlich 400. Der Knopf sperrt sich deshalb fuer die
      // Dauer der Anfrage, und eine ueberholte Antwort schreibt nicht mehr.
      if (pair.disabled) return;
      clearError(errorEl);
      const id = pair.dataset.displayPair;
      const ticket = (pairTickets.get(id) ?? 0) + 1;
      pairTickets.set(id, ticket);
      pair.disabled = true;
      try {
        const res = await api.post(`/displays/${id}/pairing-code`, {});
        if (pairTickets.get(id) !== ticket) return;
        const box = list.querySelector<HTMLElement>(`[data-display-code="${id}"]`);
        const value = list.querySelector(`[data-display-code-value="${id}"]`);
        if (box && value) {
          value.textContent = groupCode(res.data.code);
          box.hidden = false;
        }
      } catch (err) {
        if (pairTickets.get(id) === ticket) {
          showError(errorEl, errorSentence(err));
          if (isGone(err)) reloadGone();
        }
      } finally {
        // Die Liste wird hier nicht neu gezeichnet, der Knopf von eben ist also
        // noch derselbe - `isConnected` faengt den Fall trotzdem ab, falls ein
        // paralleles `reload()` ihn ersetzt hat.
        if (pair.isConnected) pair.disabled = false;
      }
      return;
    }

    const revoke = (event.target as Element).closest<HTMLElement>('[data-display-revoke]');
    if (revoke) {
      // Die Frage nennt die HANDLUNG, das Detail die FOLGE - getrennt, weil ein
      // Titel beides nicht traegt und „widerrufen" allein nicht verraet, dass
      // das Tablett an der Wand danach leer ist.
      const ok = await confirmModal(t('settings.displayRevokeConfirm', { name: revoke.dataset.name }), {
        danger: true,
        detail: t('settings.displayRevokeDetail'),
      });
      if (!ok) return;
      clearError(errorEl);
      try {
        await api.post(`/displays/${revoke.dataset.displayRevoke}/devices/${revoke.dataset.device}/revoke`, {});
        await reloadAfterSave(() => reload(container));
        // Der Dialog hat den Fokus gehalten, und `reload()` ersetzt die Liste
        // darunter - ohne das hier landet der Fokus nach dem Schliessen am
        // Dokumentanfang statt an der Stelle, an der gerade gearbeitet wurde.
        refocusAfterRender();
      } catch (err) {
        showError(errorEl, errorSentence(err));
        if (isGone(err)) reloadGone();
      }
      return;
    }

    // EIN WIDERRUFENES GERAET LAESST SICH ENTFERNEN (D#1672). Jede neue Kopplung
    // widerruft das Geraet davor, und dessen Zeile blieb fuer immer stehen.
    // Rueckgaengig gibt es nicht - die Zeile ist danach weg -, also die
    // Rueckfrage vorab, mit der Folge im Detail.
    const remove = (event.target as Element).closest('[data-display-remove-device]') as HTMLElement | null;
    if (remove) {
      const ok = await confirmModal(t('settings.displayRemoveDeviceConfirm'), {
        danger: true,
        confirmLabel: t('settings.displayRemoveDevice'),
        detail: t('settings.displayRemoveDeviceDetail'),
      });
      if (!ok) return;
      clearError(errorEl);
      try {
        await api.post(`/displays/${remove.dataset.displayRemoveDevice}/devices/${remove.dataset.device}/remove`, {});
      } catch (err) {
        // 404 heisst: schon weg. Alles andere bekommt seinen Satz - der Grund
        // des Servers uebersetzt, nicht sein englischer Text.
        if ((err as ApiError)?.status !== 404) {
          showError(errorEl, (err as ApiError)?.status === 409 && (err as ApiError).data?.reason === 'display_device_active'
            ? t('settings.displayRemoveDeviceActive')
            : errorSentence(err));
        }
      }
      try {
        await reload(container);
        refocusAfterRender();
      } catch (err) {
        showError(errorEl, loadErrorSentence(err));
      }
      return;
    }

    const del = (event.target as Element).closest('[data-display-delete]') as HTMLElement | null;
    if (del) {
      const ok = await confirmModal(t('settings.displayDeleteConfirm', { name: del.dataset.name }), {
        danger: true,
        detail: t('settings.displayDeleteDetail'),
      });
      if (!ok) return;
      clearError(errorEl);
      try {
        await api.delete(`/displays/${del.dataset.displayDelete}`);
        // Und der Rueckweg: war es das letzte Display, liest in einem
        // Ein-Personen-Haushalt wieder niemand mit, und die Felder gehoeren
        // wieder weg. Derselbe Wert, dieselbe Quelle wie beim Anlegen.
        await auth.me().catch(() => {});
        await reload(container);
        refocusAfterRender();
      } catch (err) {
        // Ein zweiter Admin hat es schon geloescht (#1909): erledigt, was
        // gewollt war - kein Fehler, nur die Liste auf den Stand bringen.
        if (isAlreadyDeleted(err, 'displays_display_not_found')) {
          await auth.me().catch(() => {});
          await reloadGone();
          refocusAfterRender();
          return;
        }
        showError(errorEl, errorSentence(err));
      }
    }
  });
}

export async function render(container: HTMLElement) {
  renderPage(container);
  await load(container);
  bindEvents(container);
}

export const __test = { displayAreasText, renderDevice };
