/**
 * Modul: Einstellungen - Gesundheit (Modul) - Vorsorge-Typregister
 * Zweck: Admin-Verwaltung von health_prevention_types - Impfungen/Vorsorge-
 *        untersuchungen, die der HAUSHALT selbst benennt (D2). Nichts ist
 *        vorbefuellt (docs/SCOPE.md schliesst mitgelieferte Kataloge aus, die
 *        veralten) - diese Seite ist der einzige Weg, einen Typ anzulegen.
 * Abhängigkeiten: /api.js, /i18n.js, /components/modal/index.ts
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, elementsOf, fieldDefault, foreign, type Markup } from '/utils/lit-draw.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { openModal, closeModal, captureModalContext, confirmOverModal, dialogInitialFocus } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { intervalMonthsToInput, intervalInputToMonths } from '/utils/health-prevention.ts';
import { rowActionEl } from '/utils/row-action.ts';
import { errorSentence, isGone, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';

type HealthPreventionType = {
  id: number;
  name: string;
  kind: string;
  icon?: string | null;
  default_interval_months?: number | string | null;
};

const KINDS = ['vaccination', 'checkup'];
const MAX_INTERVAL_MONTHS = 600;

/** Starthilfe fuer den Symbol-Dialog (#873) - der volle Vorrat bleibt ueber
 *  die Suche erreichbar, das hier ist nur, was ohne Suchbegriff im Raster
 *  steht (siehe components/icon-picker.ts#SUGGESTIONS). */
const ICON_SUGGESTIONS = [
  'syringe', 'shield-check', 'stethoscope', 'calendar-clock', 'heart-pulse',
  'activity', 'pill', 'thermometer', 'clipboard-list', 'droplet',
];

/** Monate/Jahre-Auswahl fuer das Intervall-Feld - Beschriftungen aus dem
 *  bestehenden Wiederholungs-Editor (rrule.unitMonths/unitYears), damit "alle
 *  10 Jahre" nicht ein zweites Vokabular fuer denselben Begriff bekommt. */
function intervalUnitOptions(selectedUnit: string): Markup {
  return html`${[
    ['months', t('rrule.unitMonths')],
    ['years', t('rrule.unitYears')],
  ].map(([value, label]) => html`<option value="${value}" ?selected=${selectedUnit === value}>${label}</option>`)}`;
}

let _container: HTMLElement | null = null;
let _types: HealthPreventionType[] = [];

async function loadTypes() {
  const res = await api.get('/health/prevention/types');
  _types = res.data || [];
}

function typeIntervalLabel(type: HealthPreventionType) {
  if (!type.default_interval_months) return t('settings.healthPreventionOneOff');
  // Ein Typ alle 10 Jahre eingetragen soll auch "alle 10 Jahre" lesen, nicht
  // "alle 120 Monate" - dieselbe Monate/Jahre-Umrechnung wie das Formular
  // direkt darueber, das Monate ODER Jahre entgegennimmt (Review #1256).
  const { value, unit } = intervalMonthsToInput(type.default_interval_months);
  return unit === 'years'
    ? t('settings.healthPreventionIntervalYears', { count: value })
    : t('settings.healthPreventionIntervalMonths', { count: value });
}

function typeRow(type: HealthPreventionType): Markup {
  return html`
        <div class="list-row" data-type-id="${type.id}">
          <div class="list-row__main">
            <div class="settings-prevention-type__name">
              <i data-lucide="${type.icon || 'syringe'}" class="icon-sm" aria-hidden="true"></i>
              <span class="list-row__name">${type.name}</span>
            </div>
            <div class="list-row__meta">${t(`settings.healthPreventionKind.${type.kind}`)} · ${typeIntervalLabel(type)}</div>
          </div>
          <div class="list-row__actions">
            ${rowActionEl({ icon: 'pencil', label: t('common.editNamed', { name: type.name }), attrs: { 'data-edit-type': type.id }, onClick: () => openTypeModal(type) })}
          </div>
        </div>`;
}

function typesList(types: HealthPreventionType[]): Markup {
  if (!types.length) return html`<p class="settings-card-description">${t('settings.healthPreventionTypesEmpty')}</p>`;
  return html`
    <div class="row-divided">${types.map(typeRow)}</div>`;
}

function renderPage() {
  draw(_container!, html`
    <section class="settings-section">
      <div class="settings-card">
        <h2 class="settings-card__title">${t('settings.healthPreventionTypesTitle')}</h2>
        <p class="form-hint">${t('settings.healthPreventionTypesHint')}</p>
        <div id="health-prevention-types-list">${typesList(_types)}</div>
        <div class="settings-form-actions">
          <button type="button" class="btn btn--secondary" id="health-prevention-add-type" @click=${() => openTypeModal(null)}>
            <i data-lucide="plus" aria-hidden="true"></i>
            ${t('settings.healthPreventionAddType')}
          </button>
        </div>
      </div>
    </section>
  `);
}

async function reload() {
  await loadTypes();
  renderPage();
}

/**
 * Fehler-Toast der Seite (#1909): der Satz der App, nie der des Servers. Gibt
 * es die bearbeitete Art nicht mehr, geht der Dialog zu und die Liste kommt
 * frisch vom Server.
 *
 * Geschlossen wird nur der Dialog, aus dem die Anfrage kam (`modalContext`
 * von VOR der Anfrage): kommt die Antwort, nachdem der Nutzer einen anderen
 * geoeffnet hat, bleibt der stehen (#1997).
 */
function reportError(err: unknown, modalContext: ReturnType<typeof captureModalContext>) {
  showToast(errorSentence(err), 'danger');
  if (!isGone(err)) return;
  closeModal({ force: true, context: modalContext }).then(() => reload()).then(() => refocusAfterRender()).catch(() => {});
}

/** Tauscht das Zeichen im Ausloeser der Symbolwahl; das Wort daneben bleibt stehen. */
function showIcon(trigger: HTMLElement, icon: string) {
  trigger.querySelectorAll('[data-lucide], svg.lucide').forEach((el) => el.remove());
  trigger.prepend(...elementsOf(html`<i data-lucide="${icon}" aria-hidden="true"></i>`));
}

async function pickIcon(event: Event) {
  const trigger = event.currentTarget as HTMLElement;
  const { openIconPicker } = await import('/components/icon-picker.ts');
  const hidden = trigger.parentElement!.querySelector<HTMLInputElement>('#hpt-icon')!;
  const chosen = await openIconPicker(hidden.value || null, { suggestions: ICON_SUGGESTIONS, owner: trigger });
  if (chosen === undefined) return; // Abbruch - nichts aendern
  hidden.value = chosen || 'syringe'; // "kein Symbol" ergibt hier keinen Sinn - der Typ behaelt sein Zeichen
  showIcon(trigger, hidden.value);
}

function typeForm(type: HealthPreventionType | null): Markup {
  const interval = intervalMonthsToInput(type?.default_interval_months ?? null);
  const text = (v: unknown) => fieldDefault(v == null ? '' : String(v));
  return html`
      <form id="health-prevention-type-form" class="form-stack" novalidate @submit=${(event: Event) => saveType(event, type)}>
        <div class="form-field">
          <label class="form-label" for="hpt-name">${t('settings.healthPreventionTypeName')}${foreign(REQUIRED_MARK)}</label>
          <input class="form-input" id="hpt-name" type="text" maxlength="200" required ${text(type?.name)}>
        </div>
        <div class="form-field">
          <label class="form-label" for="hpt-kind">${t('settings.healthPreventionTypeKind')}</label>
          <select class="form-input" id="hpt-kind">
            ${KINDS.map((k) => html`<option value="${k}" ?selected=${type?.kind === k}>${t(`settings.healthPreventionKind.${k}`)}</option>`)}
          </select>
        </div>
        <div class="modal-grid modal-grid--2">
          <div class="form-field">
            <label class="form-label" for="hpt-interval">${t('settings.healthPreventionTypeInterval')}</label>
            <input class="form-input" id="hpt-interval" type="number" inputmode="numeric" min="1" step="1"
                   ${text(interval.value)} placeholder="${t('settings.healthPreventionTypeIntervalPlaceholder')}">
          </div>
          <div class="form-field">
            <label class="form-label" for="hpt-interval-unit">${t('common.unit')}</label>
            <select class="form-input" id="hpt-interval-unit">${intervalUnitOptions(interval.unit)}</select>
          </div>
        </div>
        <p class="form-hint">${t('settings.healthPreventionTypeIntervalHint')}</p>
        <div class="form-field">
          <label class="form-label" id="hpt-icon-label">${t('settings.healthPreventionTypeIcon')}</label>
          <button type="button" class="btn btn--secondary settings-icon-trigger" id="hpt-icon-trigger" aria-labelledby="hpt-icon-label" @click=${pickIcon}>
            <i data-lucide="${type?.icon || 'syringe'}" aria-hidden="true"></i>
            <span>${t('iconPicker.title')}</span>
          </button>
          <input type="hidden" id="hpt-icon" ${text(type?.icon || 'syringe')}>
        </div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          ${type ? html`<button type="button" class="btn btn--danger-outline" data-action="delete" @click=${() => deleteType(type)}>
            <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
          </button>` : nothing}
          <button type="button" class="btn btn--secondary" data-action="cancel" @click=${() => closeModal({ force: true })}>${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${t(type ? 'common.save' : 'common.add')}</button>
        </div>
      </form>`;
}

function openTypeModal(type: HealthPreventionType | null) {
  openModal({
    title: t(type ? 'settings.healthPreventionEditType' : 'settings.healthPreventionAddType'),
    initialFocus: dialogInitialFocus(Boolean(type)),
    size: 'sm',
    mount: (body: HTMLElement) => draw(body, typeForm(type)),
  });
}

async function deleteType(type: HealthPreventionType) {
  // VOR der Rueckfrage: geschlossen wird nur dieser Dialog, nicht einer,
  // der waehrend der Anfrage aufgegangen ist (#1997).
  const modalContext = captureModalContext();
  const confirmed = await confirmOverModal(t('settings.healthPreventionDeleteTypeConfirm'), {
    danger: true,
    confirmLabel: t('common.delete'),
    detail: t('settings.healthPreventionDeleteTypeDetail'),
  });
  if (!confirmed) return;
  try {
    // Schon geloescht (ein anderer Admin war schneller): erledigt (#1909).
    try {
      await api.delete(`/health/prevention/types/${type.id}`);
    } catch (err) {
      if (!isAlreadyDeleted(err, 'health_prevention_type_not_found')) throw err;
    }
    closeModal({ force: true, context: modalContext });
    showToast(t('settings.healthPreventionTypeDeleted'), 'success');
    await reload();
    refocusAfterRender();
  } catch (err) {
    reportError(err, modalContext);
  }
}

async function saveType(event: Event, type: HealthPreventionType | null) {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const field = <T extends HTMLInputElement | HTMLSelectElement>(id: string) => form.querySelector<T>(`#${id}`)!;
  // Der Dialog hebt seinen Fuss aus dem Formular heraus; der Knopf gehoert ihm weiter.
  const submitBtn = [...form.elements].find((el) => (el as HTMLButtonElement).type === 'submit') as HTMLButtonElement;
  const nameEl = field<HTMLInputElement>('hpt-name');
  const intervalEl = field<HTMLInputElement>('hpt-interval');
  const name = nameEl.value.trim();
  const intervalMonths = intervalInputToMonths(intervalEl.value.trim(), field('hpt-interval-unit').value as 'months' | 'years');
  // KEINE BROWSER-BLASEN UND KEIN TOAST OHNE ORT (Critique R21, Muster
  // der Gesundheitsformulare): `novalidate`, die Regeln des Markups und
  // die zwei eigenen Pruefungen stehen am Feld, nicht als Meldung oben.
  const errors = constraintErrors(form);
  const flagged = (el: Element) => errors.some(([at]) => at === el);
  if (!name && !flagged(nameEl)) errors.push([nameEl, t('settings.healthPreventionTypeNameRequired')]);
  if ((Number.isNaN(intervalMonths) || (intervalMonths != null && (intervalMonths < 1 || intervalMonths > MAX_INTERVAL_MONTHS)))
    && !flagged(intervalEl)) {
    errors.push([intervalEl, t('settings.healthPreventionTypeIntervalInvalid')]);
  }
  if (reportFieldErrors(errors)) return;
  const body: { name: string; kind: string; icon: string; default_interval_months?: number | null } = {
    name, kind: field('hpt-kind').value, icon: field('hpt-icon').value.trim() || 'syringe',
  };
  if (intervalMonths != null) body.default_interval_months = intervalMonths;
  else if (type) body.default_interval_months = null;

  const modalContext = captureModalContext();
  submitBtn.disabled = true;
  try {
    if (type) await api.patch(`/health/prevention/types/${type.id}`, body);
    else await api.post('/health/prevention/types', body);
    closeModal({ force: true, context: modalContext });
    showToast(t('settings.healthPreventionTypeSaved'), 'success');
    await reloadAfterSave(() => reload());
    refocusAfterRender();
  } catch (err) {
    submitBtn.disabled = false;
    reportError(err, modalContext);
  }
}

export async function render(container: HTMLElement) {
  _container = container;
  await loadTypes();
  renderPage();
}
