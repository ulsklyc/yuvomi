/**
 * The waste type cards with their schedules, and the line of types without a schedule.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { renderSkeletonList } from '/utils/skeleton.js';
import { redrawList } from '/utils/list-motion.js';
import { ORDINAL_LABEL_KEYS, WEEKDAY_LABEL_KEYS } from '../constants.ts';
import { pickupWhenLabel } from '../dates.ts';
import { state, wasteState } from '../state.ts';
import { isUnscheduledType, readOnly, schedulesForType, typeById } from '../common.ts';
import { onboardingHtml, remainingPresetsHtml } from '../views/onboarding.ts';
import type { WasteSchedule, WasteType } from '../types.ts';

// -------------------------------------------------------------------------
// Types & schedules
// -------------------------------------------------------------------------

// Der Screenreader-Name der Serienzeile: Abfallart UND Rhythmus. Der Rhythmus
// allein („Jeden Montag") steht unter jeder Abfallart gleich da; erst die Art
// macht die Zeile unterscheidbar.
function scheduleRowName(schedule: WasteSchedule) {
  const summary = recurrenceSummary(schedule);
  const typeName = typeById(schedule.type_id)?.name;
  return typeName ? `${typeName}, ${summary}` : summary;
}

export function recurrenceSummary(schedule: WasteSchedule) {
  if (schedule.recurrence_kind === 'weekly') {
    const days = String(schedule.weekdays ?? '').split(',').filter(Boolean).map((code) => t(WEEKDAY_LABEL_KEYS[code]) || code).join(', ');
    return schedule.interval > 1
      ? t('waste.summaryWeeklyInterval', { interval: schedule.interval, days })
      : t('waste.summaryWeekly', { days });
  }
  if (schedule.recurrence_kind === 'monthly_ordinal_weekday') {
    const ordinal = t(ORDINAL_LABEL_KEYS[String(schedule.month_day)]) || schedule.month_day;
    const weekday = t(WEEKDAY_LABEL_KEYS[String(schedule.weekdays)]) || schedule.weekdays;
    return schedule.interval > 1
      ? t('waste.summaryOrdinalWeekdayInterval', { interval: schedule.interval, ordinal, weekday })
      : t('waste.summaryOrdinalWeekday', { ordinal, weekday });
  }
  const day = schedule.month_day === -1 ? t('waste.monthDayLastDay') : t('waste.summaryMonthDayN', { day: schedule.month_day });
  return schedule.interval > 1
    ? t('waste.summaryMonthlyInterval', { interval: schedule.interval, day })
    : t('waste.summaryMonthly', { day });
}

function nextOccurrenceForSchedule(scheduleId: number) {
  return state.occurrences.find((occ) => occ.origins.some((o) => o.kind === 'schedule' && o.schedule_id === scheduleId)) ?? null;
}

export function scheduleRowHtml(schedule: WasteSchedule): Markup {
  // DIE KARTE NENNT DIE REGEL, NICHT DEN TERMIN (R23 D14, Critique G2 P2).
  // „Naechste Abholung: Mo, 26.10. · in 2 Tagen" stand hier UND zwei Spalten
  // daneben in „Naechste Abholungen" - dieselbe Zeile zweimal. Die Karte sagt
  // jetzt nur noch, wie oft; eine Zeile darunter nur, wenn sie etwas anderes
  // weiss als die Liste: pausiert, oder keine Abholung mehr in Sicht.
  const next = nextOccurrenceForSchedule(schedule.id);
  // Nur-lesen: die Zeile bleibt LESBAR, verliert aber jede Schreib-Affordanz -
  // auch die des Haupt-Feldes, das sonst als role="button" den Bearbeiten-Dialog
  // oeffnet. Eine Zeile, die aussieht wie ein Knopf, ist ein Versprechen.
  const ro = readOnly();
  // EINE ZEILENGRAMMATIK FUER DAS GANZE MODUL (Audit UX, 2026-09-12). Diese
  // Zeile trug ihre einzige - und zerstoerende - Aktion als nacktes
  // Muelltonnen-Icon direkt in der Zeile, waehrend die Abholzeile darueber
  // dieselbe Loeschung hinter „..." fuehrt. Zwei Zeilentypen, zwei Regeln, und
  // ausgerechnet der gefaehrlichere Weg war der kuerzere: ein Fehlgriff neben
  // dem Zeilenkoerper loeschte hier sofort eine ganze Serie.
  // Ein Menue mit einem Eintrag ist bewusst in Kauf genommen - die Alternative
  // waere, die Ausnahme zur Regel zu machen.
  // EINE ELLIPSE JE KARTE (Critique R24, G2-Entsorgung-P3-2): die Terminzeile
  // trug ein eigenes "..." mit genau einem Eintrag (Loeschen) unter dem "..."
  // ihrer Abfallart - zwei Menues in einer Karte. Loeschen steht im Dialog,
  // den die Zeile oeffnet (Fuss: Loeschen mit Wort), die Zeile selbst ist
  // nur noch der Weg dorthin.
  return html`
    <div class="list-row waste-row waste-schedule-row${schedule.active ? '' : ' waste-schedule-row--paused'}" data-id="${schedule.id}">
      <div class="list-row__main${ro ? '' : ' list-row__main--interactive'}" data-action=${ro ? nothing : 'edit-schedule'} data-id=${ro ? nothing : schedule.id} role=${ro ? nothing : 'button'} tabindex=${ro ? nothing : '0'} aria-label=${ro ? nothing : t('common.editNamed', { name: scheduleRowName(schedule) })}>
        <i data-lucide="repeat" aria-hidden="true"></i>
        <span class="list-row__body">
          <span class="list-row__name">${recurrenceSummary(schedule)}</span>
          ${(schedule.active && next) ? '' : html`<span class="list-row__meta">
            ${schedule.active ? '' : html`<span class="waste-badge waste-badge--paused">${t('waste.pausedBadge')}</span>`}
            ${next ? '' : t('waste.noUpcomingPickup')}
          </span>`}
        </span>
      </div>
    </div>`;
}

/**
 * Pure: was unter einer Abfallart OHNE wiederkehrenden Termin steht. "Noch
 * kein Termin" stimmt nur, wenn auch keine Abholung dieser Art ansteht - eine
 * Einzelabholung oder eine eingelesene stand bis R17 zwei Zeilen daneben in
 * "Naechste Abholungen", und die Karte widersprach ihr. Dann nennt die Zeile
 * diese Abholung.
 */
export function typeWithoutScheduleLine(typeId: number, occurrences = state.occurrences) {
  const next = occurrences.find((occ) => occ.type_id === typeId);
  return next ? `${t('waste.nextPickupLabel')}: ${pickupWhenLabel(next.date_key)}` : t('waste.noSchedulesYet');
}

/**
 * "Noch kein Termin" MIT DEM WEG DORTHIN (R20, Re-Critique 2026-10-17 a2
 * P2-5). Die Zeile sagte, was fehlt, und der Weg lag im "..." der Karte. Jetzt
 * steht "Termin hinzufuegen" daneben - derselbe `add-schedule` wie im Menue.
 * Nicht bei einer archivierten Abfallart (sie nimmt keine Termine an) und nicht
 * bei `read`; und nicht, wenn eine Einzelabholung schon die naechste nennt.
 */
export function typeWithoutScheduleHtml(type: WasteType, ro = readOnly()): Markup {
  const line = typeWithoutScheduleLine(type.id);
  const offer = !ro && !type.archived && !state.occurrences.some((occ) => occ.type_id === type.id);
  if (!offer) return html`<p class="waste-schedule-list__empty">${line}</p>`;
  return html`<div class="waste-schedule-list__empty waste-schedule-list__empty--action"><span>${line}</span><button type="button" class="btn btn--secondary btn--sm" data-action="add-schedule" data-type-id="${type.id}"><i data-lucide="plus" aria-hidden="true"></i>${t('waste.addSchedule')}</button></div>`;
}

export function unscheduledTypesHtml(types: WasteType[], ro = readOnly()): Markup {
  if (!types.length) return nothing;
  const names = types.map((type) => {
    const icon = html`<i data-lucide="${type.icon || 'trash-2'}" style="color:${type.color}" aria-hidden="true"></i>`;
    return ro
      ? html`<span class="waste-unscheduled__name">${icon}<span>${type.name}</span></span>`
      : html`<button type="button" class="waste-unscheduled__name" data-action="edit-type" data-id="${type.id}" aria-label="${t('common.editNamed', { name: type.name })}">${icon}<span>${type.name}</span></button>`;
  });
  return html`
    <div class="waste-type-card waste-type-card--unscheduled">
      <div class="waste-unscheduled">
        <div class="waste-unscheduled__text">
          <span class="waste-unscheduled__label">${t('waste.typesWithoutSchedule')}</span>
          <span class="waste-unscheduled__names">${names}</span>
        </div>
        ${ro ? '' : html`<button type="button" class="btn btn--secondary btn--sm" data-action="add-schedule"><i data-lucide="plus" aria-hidden="true"></i>${t('waste.addSchedule')}</button>`}
      </div>
    </div>`;
}

export function typeCardHtml(type: WasteType, index: number, total: number): Markup {
  const schedules = schedulesForType(type.id);
  const ro = readOnly();
  const menuId = `waste-type-menu-${type.id}`;
  // Drei nackte Icon-Knoepfe (hoch, runter, plus) standen hier nebeneinander -
  // dieselbe Zeilenbreite, die sich die Abholzeile mit EINEM „..." nimmt. Bei
  // langen Abfallart-Namen („Gelber Sack / Leichtverpackungen") drueckten sie
  // den Namen auf zwei Zeilen, und keiner der drei trug eine Beschriftung.
  //
  // GRENZEN WERDEN WEGGELASSEN, NICHT AUSGEGRAUT: vorher trugen die
  // Pfeil-Knoepfe an der ersten/letzten Position `disabled` - ein toter Knopf,
  // der Platz und Aufmerksamkeit kostet und nichts erklaert. Das Menue der
  // Abholzeile fuehrt es schon anders vor: was nicht geht, steht nicht drin.
  // Bei genau EINER Abfallart verschwinden damit beide Pfeile, und das ist die
  // ehrliche Auskunft - Sortieren gibt es dann nicht.
  const menuItems: Markup[] = [
    ...(index > 0 ? [html`<button type="button" role="menuitem" class="popover-menu__item" data-action="move-type-up" data-id="${type.id}"><i data-lucide="chevron-up" aria-hidden="true"></i>${t('waste.moveTypeUp')}</button>`] : []),
    ...(index < total - 1 ? [html`<button type="button" role="menuitem" class="popover-menu__item" data-action="move-type-down" data-id="${type.id}"><i data-lucide="chevron-down" aria-hidden="true"></i>${t('waste.moveTypeDown')}</button>`] : []),
    html`<button type="button" role="menuitem" class="popover-menu__item" data-action="add-schedule" data-type-id="${type.id}"><i data-lucide="plus" aria-hidden="true"></i>${t('waste.addSchedule')}</button>`,
  ];
  return html`
    <div class="waste-type-card${type.archived ? ' waste-type-card--archived' : ''}" data-type-id="${type.id}">
      <div class="list-row waste-row waste-type-row">
        <div class="list-row__main${ro ? '' : ' list-row__main--interactive'}" data-action=${ro ? nothing : 'edit-type'} data-id=${ro ? nothing : type.id} role=${ro ? nothing : 'button'} tabindex=${ro ? nothing : '0'}>
          <i data-lucide="${type.icon || 'trash-2'}" style="color:${type.color}" aria-hidden="true"></i>
          <span class="list-row__body">
            <span class="list-row__name">${type.name}${type.archived ? html` <span class="waste-badge">${t('waste.archived')}</span>` : ''}</span>
          </span>
        </div>
        ${ro ? '' : html`
          <div class="row-actions">
            <button type="button" class="row-action" popovertarget="${menuId}" aria-haspopup="menu" aria-expanded="false" aria-label="${t('common.moreActionsNamed', { name: type.name })}">
              <i data-lucide="more-horizontal" aria-hidden="true"></i>
            </button>
            <div class="popover-menu" id="${menuId}" popover role="menu">
            ${menuItems}
            </div>
          </div>`}
      </div>
      <div class="waste-schedule-list">
        ${schedules.length ? schedules.map(scheduleRowHtml) : typeWithoutScheduleHtml(type, ro)}
      </div>
    </div>`;
}

export function renderTypes() {
  const host = wasteState._container!.querySelector<HTMLElement>('#waste-types-list');
  if (!host) return;
  redrawList(host, () => drawTypes(host), { selector: '.waste-type-card[data-type-id]', keyAttr: 'data-type-id' });
}

function drawTypes(host: HTMLElement) {
  if (state.loading) {
    draw(host, html`${foreign(renderSkeletonList({ rows: 3, lines: 2 }))}`);
    return;
  }
  if (!state.types.length) {
    // Der EINE Onboarding-Block (onboardingHtml) - auch der Leerzustand
    // bietet einem Nur-lesen-Nutzer keinen Anlegeweg an.
    draw(host, onboardingHtml({ readOnly: readOnly() }));
    if (window.lucide) window.lucide.createIcons({ el: host });
    return;
  }
  const unscheduled = state.types.filter((type) => isUnscheduledType(type));
  // Position und Grenzen des Hoch/Runter-Menues zaehlen nur die Karten, die
  // stehen (R24 S13) - die leeren Arten haben in der Zeile "Ohne Termin" keine
  // Lage, und ein Tausch mit ihnen waere unsichtbar (moveType).
  const listed = state.types.filter((type) => !unscheduled.includes(type));
  draw(host, html`${listed.map((type, index) => typeCardHtml(type, index, listed.length))}${unscheduledTypesHtml(unscheduled)}${remainingPresetsHtml()}`);
  if (window.lucide) window.lucide.createIcons({ el: host });
}
