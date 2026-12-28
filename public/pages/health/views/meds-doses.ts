/**
 * Due doses, as-needed doses, adherence and the log history of the medication.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { t, formatTime } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing } from 'lit-html';
import { foreign } from '/utils/lit-draw.ts';
import { offerUndo } from '/utils/undo-delete.ts';
import { addLocalDays, todayKey } from '/shared/date.ts';
import { nowDateTimeValue, zonedDateKey } from '/shared/timezone.ts';
import { confirmModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { computeDueDoses, computeAdherence, medicationCurrentOn, prnDoseState, splitRemaining, toLocalStamp, parseLogInstant, createDoseAttempts } from '/utils/health-meds.ts';
import { cardEmptyRowHtml } from '/utils/empty-state.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { healthState, healthHooks } from '../state.ts';
import type { MedicationRow, MedicationLogRow } from '../types.ts';
import { fmtNum } from '../format.ts';
import { canEditFor, readOnly } from '../access.ts';
import { allLogsInRange, allSchedules, findLogForDose, meds } from './meds-model.ts';
import { overview } from './overview-model.ts';
import { reportError } from '../reload.ts';
import { visibleRows } from '../undo-delete.ts';
import { showToast } from '/utils/toast-show.ts';

export function dueTodayMarkup() {
  const today = todayKey();
  const due = computeDueDoses(allSchedules(), { from: today, to: today });
  if (!due.length) {
    // Ein Abschnitt in einem Bereich mit Inhalt: die ruhige Zeile (R22, D12).
    return html`${foreign(cardEmptyRowHtml(t('health.meds.dueToday.empty'), { className: 'card-empty-row--surface' }))}`;
  }
  const rows = due.map((dose) => {
    const med = meds.list.find((m) => m.id === dose.medicationId);
    return dueRowMarkup(dose, med, findLogForDose(dose));
  });
  return html`<ul class="health-meds__due-list">${rows}</ul>`;
}

/**
 * Rechte Seite einer faelligen Dosis: Zustand oder die zwei Handlungen.
 *
 * EIN Renderer fuer beide Zeilen (`dueRowMarkup`, `overviewDueRowMarkup`) -
 * zweimal ist eine Korrektur hier nur in einer der beiden gelandet. `hooks`
 * trennt nur die Verdrahtung (`data-dose-take` gegen `data-ov-dose-take`).
 *
 * Die Knoepfe nennen das Medikament (Re-Critique 2026-09-28, A6 P2-3): zwei
 * Zeilen mit zweimal „Einnehmen" waren fuer den Screenreader ununterscheidbar.
 * Und der Einnehmen-Knopf traegt keinen Haken mehr: mobil fiel sein Wort weg,
 * und der gefuellte Haken-Kreis las sich als „erledigt" - die Grammatik der
 * Erinnerungen fuer den ZUSTAND danach, den `health-dose__status--taken` zeigt.
 * Die Tablette sagt, was der Knopf tut.
 */
const DOSE_HOOKS = { take: 'data-dose-take', skip: 'data-dose-skip' };
export const OVERVIEW_DOSE_HOOKS = { take: 'data-ov-dose-take', skip: 'data-ov-dose-skip' };

/** Eine faellige Dosis, wie computeDueDoses() sie liefert. */
export interface DueDose {
  scheduleId: number | null;
  medicationId: number | null;
  date: string;
  time: string;
  scheduledAt: string;
  dose_qty: number | null;
}

export function doseActionsMarkup(dose: DueDose, log: MedicationLogRow | null | undefined, name: string, own: boolean, hooks = DOSE_HOOKS) {
  const status = log?.status;
  // Eingenommen sagt der volle Ring vorn (doseCheckMarkup), kein Wort am Ende.
  if (status === 'taken') return nothing;
  if (status === 'skipped') {
    return html`<span class="health-dose__status health-dose__status--skipped"><i data-lucide="x" aria-hidden="true"></i>${t('health.meds.status.skipped')}</span>`;
  }
  if (!own) {
    return html`<span class="health-dose__status">${t('health.meds.status.pending')}</span>`;
  }
  // UEBERSPRINGEN IM MEHR-KNOPF (R21, D10 Zeilen-Endzone). Einnehmen ist seit
  // R24 (E10) der Ring VOR der Zeile (doseCheckMarkup); die Endzone traegt nur
  // noch den Mehr-Knopf. Der Eintrag traegt dieselben Haken und Daten wie der
  // Knopf vorher; wireMeds()/wireOverview() finden ihn ueber denselben Selektor.
  const skipAttrs = {
    [hooks.skip]: true,
    'data-med-id': dose.medicationId,
    'data-schedule-id': dose.scheduleId ?? '',
    'data-scheduled-at': dose.scheduledAt,
    'data-log-id': log?.id ?? '',
    'data-dose': dose.dose_qty ?? '',
  };
  const menuId = `${hooks === OVERVIEW_DOSE_HOOKS ? 'ov' : 'meds'}-dose-menu-${dose.medicationId}-${String(dose.scheduledAt).replace(/[^\w-]/g, '')}`;
  return html`
      <div class="health-dose__actions">
        ${foreign(rowMenuHtml({
          id: menuId,
          label: t('common.moreActionsNamed', { name }),
          className: 'row-action--slim',
          items: [{ action: 'skip-dose', icon: 'skip-forward', label: t('health.meds.skip'), attrs: skipAttrs }],
        }))}
      </div>`;
}

/**
 * EINNEHMEN IST ABHAKEN (R24, E10; Critique G5-Gesundheit-P2-1). Bis dahin
 * stand "Einnehmen" als gefuellter Primaerknopf in jeder faelligen Zeile -
 * zwei bis drei Primaere je Ansicht neben dem FAB. Einnehmen hat ein
 * feststehendes Ergebnis wie das Erledigen einer Aufgabe, und dafuer gibt es
 * EIN Zeichen (R23 D7): den Ring vor der Zeile (`.check-ring`, list-row.css).
 * Tipp = eingenommen, der Toast nennt das Medikament und nimmt zurueck
 * (acknowledgeDose). Eingenommen ist der Ring voll; ohne Recht oder nach dem
 * Ueberspringen steht er als Zeichen (`--static`), nicht als Knopf.
 */
export function doseCheckMarkup(dose: DueDose, log: MedicationLogRow | null | undefined, name: string, own: boolean, hooks = DOSE_HOOKS) {
  const status = log?.status;
  const tick = html`<i data-lucide="check" class="check-ring__check" aria-hidden="true"></i>`;
  if (status === 'taken') {
    return html`<span class="health-dose__check check-ring check-ring--static check-ring--done" role="img" aria-label="${t('health.meds.status.taken')}">${tick}</span>`;
  }
  if (status === 'skipped' || !own) {
    return html`<span class="health-dose__check check-ring check-ring--static" aria-hidden="true">${tick}</span>`;
  }
  const label = t('health.meds.takeNamed', { name });
  const scheduleId = dose.scheduleId ?? '';
  const logId = log?.id ?? '';
  const qty = dose.dose_qty ?? '';
  // Zwei Vorlagen statt eines gebundenen Attributnamens (LIT-BINDING): der
  // Haken unterscheidet nur, wer den Knopf verdrahtet (Tab oder Uebersicht).
  if (hooks === OVERVIEW_DOSE_HOOKS) {
    return html`<button type="button" class="health-dose__check check-ring" data-ov-dose-take data-med-id=${dose.medicationId ?? ''} data-schedule-id=${scheduleId} data-scheduled-at=${dose.scheduledAt} data-log-id=${logId} data-dose=${qty} aria-label=${label}>${tick}</button>`;
  }
  return html`<button type="button" class="health-dose__check check-ring" data-dose-take data-med-id=${dose.medicationId ?? ''} data-schedule-id=${scheduleId} data-scheduled-at=${dose.scheduledAt} data-log-id=${logId} data-dose=${qty} aria-label=${label}>${tick}</button>`;
}

/** Der Ring quittiert den Tipp sofort; scheitert die Buchung, wird er wieder leer. */
export function markDoseCheck(btn: HTMLElement | null, on: boolean) {
  if (btn?.classList?.contains('check-ring')) btn.classList.toggle('check-ring--done', on);
}

/**
 * Die Uhrzeit einer geplanten Dosis, in beiden Listen dieselbe. Ist sie vorbei und
 * nichts gebucht, steht "Ueberfaellig" darunter - Farbe UND Wort (#1503): eine Dosis
 * von vor zwoelf Stunden sah aus wie eine kommende.
 */
export function doseTimeMarkup(dose: DueDose, log: MedicationLogRow | null | undefined) {
  const open = log?.status !== 'taken' && log?.status !== 'skipped';
  if (!open || dose.scheduledAt >= nowDateTimeValue()) return html`<span class="health-dose__time">${dose.time}</span>`;
  return html`<span class="health-dose__time health-dose__time--overdue">${dose.time} <span class="health-dose__overdue">${t('health.meds.overdue')}</span></span>`;
}

export function dueRowMarkup(dose: DueDose, med: MedicationRow | null | undefined, log: MedicationLogRow | null | undefined) {
  const name = med ? med.name : '';
  const own = canEditFor(meds.personId, meds.meId);
  const doseText = dose.dose_qty != null ? ` · ${t('health.meds.doseQty', { count: fmtNum(dose.dose_qty) })}` : '';

  return html`
    <li class="list-row health-dose health-dose--check">
      ${doseCheckMarkup(dose, log, name, own)}
      ${doseTimeMarkup(dose, log)}
      <span class="list-row__name health-dose__name">${name}${doseText}</span>
      ${doseActionsMarkup(dose, log, name, own)}
    </li>`;
}

// --------------------------------------------------------
// Bedarfsmedikation (#700)
//
// „Bei Bedarf" gab es seit jeher als Feld, als Abzeichen und als Spalte - nur
// keinen Knopf: beide Buchungspfade hingen an `data-schedule-id`, und ein
// Bedarfsmedikament hat definitionsgemaess keinen Zeitplan. Yuvomi versprach
// hier etwas, das es nicht einloeste.
//
// Der Abschnitt steht bewusst EINMAL da und wird von beiden Tabs benutzt
// (Medikamente und Uebersicht). Die Datei fuehrt fuer die geplante Dosis zwei
// getrennte Renderer - `dueRowMarkup` und `overviewDueRowMarkup` -, und genau
// dort ist eine Korrektur schon einmal nur in einem der beiden gelandet.
// --------------------------------------------------------

/** Der Datenzugang eines Tabs, damit ein Renderer beiden dient. */
function prnScope(scope: string) {
  return scope === 'overview'
    ? { list: overview.meds, logs: overview.logsByMed, own: canEditFor(overview.personId, overview.meId), reload: healthHooks.reloadOverview }
    : { list: meds.list,     logs: meds.logsByMed,     own: canEditFor(meds.personId, meds.meId),         reload: healthHooks.reloadMeds };
}

/** Die aktiven Bedarfsmedikamente eines Tabs. */
export function prnMeds(scope: string) {
  const today = todayKey();
  return prnScope(scope).list.filter((m) => m.prn && medicationCurrentOn(m, today));
}

/** Zeitpunkt lesbar: die Uhrzeit allein nur, wenn sie noch heute liegt. */
function prnWhenLabel(at: Date) {
  // `at` ist ein Zeitpunkt: sein Kalendertag kommt aus der Anzeigezone, nicht aus
  // den Browser-Gettern - sonst vergleicht die Zeile zwei verschiedene Uhren.
  const sameDay = zonedDateKey(at) === todayKey();
  return sameDay ? formatTime(at) : `${dateText(at)} ${formatTime(at)}`;
}

/** Restdauer als „5 Std. 20 Min." bzw. „20 Min.". */
function prnRemainingLabel(ms: number) {
  const { hours, minutes } = splitRemaining(ms);
  return hours > 0
    ? t('health.meds.prn.remainingHm', { hours, minutes })
    : t('health.meds.prn.remainingM', { minutes });
}

/**
 * Der Stand als zwei Angaben - die handlungsleitende zuerst.
 *
 * Vorn steht immer die absolute Uhrzeit, weil sie auch in drei Stunden noch
 * stimmt; „noch 5 Std. 20 Min." ist nur in dem Moment richtig, in dem man
 * hinsieht. Die Zweitangabe faellt bei Enge weg (health.css) - dieselbe
 * Antwort, die die geplante Dosis daneben schon gibt, und der volle Satz
 * bleibt am `title`/`aria-label` haengen.
 *
 * @returns {{ lead:string, detail:string, full:string }}
 */
function prnStatusParts(state: ReturnType<typeof prnDoseState>) {
  if (!state.allowed && state.nextAllowedAt) {
    const lead = t('health.meds.prn.nextAt', { time: prnWhenLabel(state.nextAllowedAt) });
    const detail = prnRemainingLabel(state.remainingMs);
    return { lead, detail, full: `${lead} · ${detail}` };
  }
  if (!state.lastTakenAt) {
    const lead = t('health.meds.prn.never');
    return { lead, detail: '', full: lead };
  }
  const lead = t('health.meds.prn.ready');
  const detail = t('health.meds.prn.lastTaken', { time: prnWhenLabel(state.lastTakenAt) });
  return { lead, detail, full: `${lead} · ${detail}` };
}

/** Die Statuszeile als Markup - eine Quelle fuer Erstaufbau und Minutentakt. */
function prnStatusMarkup(state: ReturnType<typeof prnDoseState>) {
  const parts = prnStatusParts(state);
  // Der Countdown wird aus `data-prn-next` neu geschrieben, nicht aus einem
  // laufenden Zaehler - deshalb ueberlebt er Reload und Geraetewechsel.
  //
  // Der Zeitpunkt steht NUR am wartenden Stand. `nextAllowedAt` existiert auch,
  // wenn er laengst verstrichen ist, und der Minutentakt liest jedes gesetzte
  // Attribut: eine abgelaufene Zeile haette ihn bei jedem Tick als „gerade
  // abgelaufen" gemeldet und damit im Minutenrhythmus beide Tabs neu gebaut -
  // ein offenes Einnahmeprotokoll klappt dabei zu, Scrollstand und Fokus gehen
  // verloren.
  const countdown = state.allowed ? '' : state.nextAllowedAt!.toISOString();
  return html`
    <span class="health-prn__status" data-prn-countdown title="${parts.full}"
          data-prn-next="${countdown}">
      <span class="health-prn__lead">${parts.lead}</span>
      ${parts.detail ? html`<span class="health-prn__detail">${parts.detail}</span>` : nothing}
    </span>`;
}

export function prnRowMarkup(med: MedicationRow, scope: string, own: boolean) {
  const s = prnScope(scope);
  const state = prnDoseState(med, s.logs[med.id] || []);
  const doseText = med.prn_dose_qty != null
    ? t('health.meds.doseQty', { count: fmtNum(med.prn_dose_qty) })
    : med.dosage_text || '';

  // DERSELBE RING WIE BEI DER GEPLANTEN DOSIS (R24, E10): vorher ein
  // Kapselknopf "Einnehmen" - gefuellt, solange die Dosis erlaubt war, ghost
  // waehrend des Mindestabstands. Der Ring bleibt nach dem Tipp leer: eine
  // Bedarfsdosis ist nie "fertig", die Statuszeile sagt, wann die naechste
  // erlaubt ist. Wartend fragt der Tipp nach (handlePrnDose).
  const action = own
    ? html`<button type="button" class="health-dose__check check-ring"
               data-prn-take data-prn-scope="${scope}" data-med-id="${med.id}"
               aria-label="${t('health.meds.takeNamed', { name: med.name })}"><i data-lucide="check" class="check-ring__check" aria-hidden="true"></i></button>`
    : nothing;

  return html`
    <li class="list-row health-dose health-prn${own ? ' health-dose--check' : ''}${state.allowed ? '' : ' is-waiting'}">
      ${action}
      <span class="list-row__name health-dose__name">${med.name}${doseText ? ` · ${doseText}` : nothing}</span>
      ${prnStatusMarkup(state)}
    </li>`;
}

/** Die Liste selbst - ohne Ueberschrift, die setzt der jeweilige Tab. */
export function prnListMarkup(scope: string) {
  const list = prnMeds(scope);
  if (!list.length) return nothing;
  const own = prnScope(scope).own;
  return html`<ul class="health-meds__due-list">${list.map((m) => prnRowMarkup(m, scope, own))}</ul>`;
}

/**
 * Schreibt die Countdown-Zeilen neu, ohne die Seite anzufassen.
 *
 * Einmal pro Minute reicht: die Anzeige rundet ohnehin auf volle Minuten auf.
 * Laeuft der Abstand waehrenddessen ab, holt der naechste Durchlauf den ganzen
 * Abschnitt frisch, damit der Knopf seine Rolle wechselt.
 */
function refreshPrnCountdowns() {
  const now = Date.now();
  let expired = false;
  for (const el of document.querySelectorAll<HTMLElement>('[data-prn-countdown]')) {
    const next = parseLogInstant(el.dataset.prnNext as string);
    if (!next) continue;
    const remaining = next.getTime() - now;
    if (remaining <= 0) { expired = true; continue; }
    const lead = t('health.meds.prn.nextAt', { time: prnWhenLabel(next) });
    const detail = prnRemainingLabel(remaining);
    el.title = `${lead} · ${detail}`;
    el.querySelector('.health-prn__lead')!.textContent = lead;
    const detailEl = el.querySelector('.health-prn__detail');
    if (detailEl) detailEl.textContent = detail;
  }
  return expired;
}

/** Startet den Minutentakt, sobald ein Countdown auf der Seite steht. */
export function ensurePrnTicker() {
  if (healthState.prnTicker) return;
  healthState.prnTicker = window.setInterval(() => {
    if (!document.querySelector('[data-prn-countdown]')) { stopPrnTicker(); return; }
    if (!refreshPrnCountdowns()) return;
    // Abgelaufen: der Abschnitt muss neu, sonst bliebe der Knopf im
    // Warte-Zustand stehen, obwohl die Dosis erlaubt ist. Beide Tabs sind
    // gleichzeitig im DOM (nur eines sichtbar) - deshalb kein `else if`, sonst
    // bliebe das jeweils andere auf dem alten Stand stehen.
    if (meds.root?.isConnected) healthHooks.renderMedsShell!();
    if (overview.root?.isConnected) healthHooks.renderOverviewShell!();
  }, 60_000);
}

function stopPrnTicker() {
  if (!healthState.prnTicker) return;
  window.clearInterval(healthState.prnTicker);
  healthState.prnTicker = null;
}

// Welche Medikamente gerade gebucht werden. Denselben Knopf gibt es mehrfach -
// je Tab einen, beide gleichzeitig gemountet, und bei einem Medikament mit Plan
// UND Bedarf zusaetzlich den geplanten neben dem der Bedarfszeile. `btn.disabled`
// sperrt nur den angeklickten: wer waehrend der laufenden Anfrage den Tab
// wechselt oder die andere Zeile nimmt, bucht dieselbe Dosis ein zweites Mal,
// samt zweitem Bestandsabzug.
export const doseInFlight = new Set();

/** JEDEN Buchungsknopf eines Medikaments sperren oder freigeben. */
export function setDoseBusy(medId: number, busy: boolean) {
  if (busy) doseInFlight.add(medId); else doseInFlight.delete(medId);
  for (const el of doseButtonsFor(medId)) el.disabled = busy;
}

/** Alle Knoepfe, die fuer dieses Medikament eine Dosis buchen - geplant wie bei Bedarf. */
function doseButtonsFor(medId: number) {
  return document.querySelectorAll<HTMLButtonElement>(
    `[data-prn-take][data-med-id="${medId}"],`
    + `[data-dose-take][data-med-id="${medId}"], [data-dose-skip][data-med-id="${medId}"],`
    + `[data-ov-dose-take][data-med-id="${medId}"], [data-ov-dose-skip][data-med-id="${medId}"]`,
  );
}

/** Eine Bedarfsdosis buchen. */
export async function handlePrnDose(btn: HTMLButtonElement) {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const scope = btn.dataset.prnScope;
  const s = prnScope(scope!);
  const medId = Number(btn.dataset.medId);
  const med = s.list.find((m) => m.id === medId);
  if (!med) return;
  if (doseInFlight.has(medId)) return;

  const state = prnDoseState(med, s.logs[medId] || []);
  // Nicht gesperrt, nur gefragt: der Mindestabstand ist eine Empfehlung vom
  // Beipackzettel, kein Schloss - und wer eine Dosis wirklich frueher nimmt,
  // soll sie eintragen koennen, statt sie zu verschweigen. Der Dialog nennt
  // den Zeitpunkt, um den es geht.
  const fruehGefragt = Boolean(!state.allowed && state.nextAllowedAt);
  if (fruehGefragt) {
    const ok = await confirmModal(t('health.meds.prn.earlyConfirm'), {
      detail: t('health.meds.prn.earlyDetail', {
        time: prnWhenLabel(state.nextAllowedAt!),
        remaining: prnRemainingLabel(state.remainingMs),
      }),
      confirmLabel: t('health.meds.prn.earlyConfirmAction'),
    });
    if (!ok) return;
  }

  setDoseBusy(medId, true);
  markDoseCheck(btn, true);
  const dose = med.prn_dose_qty != null ? Number(med.prn_dose_qty) : null;
  let booked: { data?: MedicationLogRow; stock_deducted?: number } | null = null;
  try {
    // Eine Bedarfsdosis hat kein Vorkommen, an dem der Server eine Wiederholung
    // erkennen koennte - nur ihr Schluessel (postDose) haelt einen zweiten Tipp
    // nach verlorener Antwort davon ab, doppelt zu buchen und abzuziehen. Er
    // gilt nur fuer den unmittelbaren Wiederholversuch: nach dem Wiederhol-
    // fenster oder dem naechsten Laden der Dosis-Daten ist ein Tipp eine neue
    // Dosis mit neuem Schluessel (createDoseAttempts, utils/health-meds.ts).
    booked = await postDose(`prn:${medId}`, `/health/medications/${medId}/logs`, () => ({
      status: 'taken',
      // Wanduhrzeit, keine ISO-Zone: die Route kuerzt den Wert auf Minuten und
      // wuerfe die Zone weg - die Einnahme stuende dann mit der UTC-Zahl im
      // Protokoll und der Countdown rechnete daneben.
      taken_at: toLocalStamp(),
      // Der Bestandsabzug faehrt in derselben Anfrage mit (#2069): der Server
      // bucht Dosis und Abzug in einer Transaktion und rechnet vom gespeicherten
      // Bestand aus. Ohne erfassten Bestand bleibt dort alles beim Alten.
      ...(dose != null && Number.isFinite(dose) ? { dose_qty: dose, stock_deduct: dose } : {}),
    }), medId);
  } catch (err) {
    console.error('[Health] prn dose error:', err);
    setDoseBusy(medId, false);
    markDoseCheck(btn, false);
    reportError(err, 'health.meds.doseError', healthHooks.reloadMedViews, { fromDialog: false });
    return;
  }

  // "<Medikament> eingenommen." mit Rueckweg (R23, D6), der den Abzug wieder
  // gutschreibt - bis R23 blieb die Tablette abgezogen (#701 korrigierte nur
  // den Eintrag), und ein Toast "Eintrag aktualisiert." stapelte sich.
  acknowledgeDose(booked, med.name, 'take');
  // Erst nach dem Neuzeichnen freigeben: bis dahin darf kein Zwilling scharf
  // sein. Freigegeben wird ueber `setDoseBusy` und nicht ueber das Set allein -
  // die Knoepfe von eben sind beim Neuzeichnen verschwunden, und die neuen sind
  // gerade erst durch `wirePrn` gesperrt worden, weil die Buchung da noch lief.
  // Ein blosses `delete` haette den Eintrag geraeumt und den Knopf gesperrt
  // gelassen: bei einem Medikament ohne Mindestabstand bis zum naechsten
  // Seitenaufbau.
  await healthHooks.reloadMedViews!();
  setDoseBusy(medId, false);
  // Nur nach der Rueckfrage: ohne sie wurde auf diesem Weg kein Dialog
  // geschlossen, und das Nachfassen griffe auf den Merker eines frueheren zurueck
  // (#1083). Nach `setDoseBusy`, sonst traefe es den noch gesperrten Knopf.
  if (fruehGefragt) refocusAfterRender();
}

export function adherenceMarkup() {
  const today = todayKey();
  const from = addLocalDays(today, -(meds.adherenceDays - 1));
  const planned = computeDueDoses(allSchedules(), { from, to: today }).length;
  const a = computeAdherence(allLogsInRange(from, today), planned);

  // Seit Block 2 die geteilte Kennzahlkarte: Titel + Zeitraum teilen sich die
  // Meta-Zeile, der Balken ist der geteilte __progress (Zweitkanal zur Zahl).
  const head = html`
    <div class="metric-card__meta">
      <span class="metric-card__label">${t('health.meds.adherence.title')}</span>
      <span>${t('health.meds.adherence.period', { days: meds.adherenceDays })}</span>
    </div>`;

  if (a.rate === null) {
    return html`<div class="metric-card">${head}
      <div class="metric-card__note">${t('health.meds.adherence.noData')}</div></div>`;
  }
  // Geplant, aber noch nichts protokolliert: KEIN großes rotes „0 %" — das liest
  // sich als Vorwurf. Stattdessen ein neutraler Frühzustand (Adherence-Scham vermeiden).
  if (a.taken === 0) {
    return html`<div class="metric-card">${head}
      <div class="metric-card__note">${t('health.meds.adherence.notStarted')}</div></div>`;
  }
  const pct = Math.round(a.rate * 100);
  return html`
    <div class="metric-card">
      ${head}
      <div class="metric-card__value">${fmtNum(pct)}%</div>
      <div class="metric-card__progress" role="progressbar" aria-label="${t('health.meds.adherence.title')}"
           aria-valuemin="0" aria-valuemax="100"
           aria-valuenow="${pct}" aria-valuetext="${pct}%"><span style="--fill:${pct / 100}"></span></div>
      <div class="metric-card__note">${t('health.meds.adherence.summary', { taken: a.taken, planned: a.planned })}</div>
    </div>`;
}

// Einnahmeprotokoll als aufklappbare Ansicht unter der Adhärenz (Audit R2,
// A2-22): die aggregierte Zahl bekommt ihre nachlesbaren Belege - bisher gab
// es das Protokoll nur als CSV-Export. Zurueck geht es seitenweise ohne
// Zeitgrenze (#2879, meds-history.ts).
export function medLogHistoryMarkup() {
  if (!meds.list.length) return nothing;
  const history = meds.history;
  const entries = [];
  for (const m of meds.list) {
    // Solange die erste Seite nicht da ist (oder ausblieb): das geladene Fenster.
    const rows: Array<MedicationLogRow & { missed?: boolean }> = history.loaded
      ? visibleRows('medLogs', history.rows).filter((l) => l.medication_id === m.id)
      : (meds.logsByMed[m.id] || []);
    for (const l of rows) {
      entries.push({
        id: l.id, med: m.name, at: l.taken_at || l.scheduled_at || l.created_at || '', status: l.status,
        missed: Boolean(l.missed), key: String(l.scheduled_at || l.taken_at || l.created_at || '').slice(0, 16),
      });
    }
  }
  // Die Reihenfolge des Servers (GET /health/logs), damit eine aeltere Seite
  // unten anschliesst statt sich einzusortieren.
  entries.sort((a, b) => b.key.localeCompare(a.key) || b.id - a.id);
  const shown = history.loaded ? entries : entries.slice(0, 10);

  // Dasselbe ausdrueckliche Betreuungsrecht wie beim Buchen und Abhaken gilt
  // auch fuer die Korrektur (#999). Der Server zieht diese Grenze zentral ueber
  // `ownLogRow` -> `writableChild`; die Oberflaeche muss deshalb denselben
  // bereits geladenen Grant verwenden statt einer engeren Eigentuemerpruefung.
  const own = canEditFor(meds.personId, meds.meId);

  const rows = shown.map((e) => {
    // Uebersprungen und ausstehend sind beide "nicht genommen" und treten
    // gleich weit zurueck; unterscheiden tut sie das Wort daneben.
    const muted = e.status !== 'taken';
    // Den Wert selbst an die Formatierer, kein `new Date(d)` (#1539): `taken_at`
    // und `scheduled_at` sind Wanduhrzeit des Haushalts, ein Date daraus waere
    // ein Zeitpunkt der GERAETE-Zone, und `formatTime` rechnete ihn danach in
    // die Haushaltszone um. `created_at` traegt sein `Z` und wird umgerechnet -
    // der Tag deshalb ueber `zonedDateKey`, nicht ueber die ersten zehn Zeichen.
    const d = String(e.at);
    const timeLabel = d.length >= 16
      ? `${dateText(zonedDateKey(d))} · ${formatTime(d)}`
      : dateText(d.slice(0, 10));
    // Drei Staende, nicht zwei: das Protokoll kannte nur "uebersprungen" und
    // "sonst genommen" und schrieb damit "Genommen" unter jede ausstehende
    // Dosis. Solange es keinen Weg zurueck gab, fiel das kaum auf - seit es
    // einen gibt (#701), waere es die Zeile, die der Korrektur widerspricht.
    // "Verpasst" entscheidet der Server (#2879): ausstehend und der Tag vorbei.
    const state = e.missed ? 'missed' : e.status;
    const statusLabel = {
      missed: t('health.meds.status.missed'),
      skipped: t('health.meds.status.skipped'),
      pending: t('health.meds.log.statusPending'),
    }[state] ?? t('health.meds.status.taken');
    const icon = { missed: 'circle-alert', skipped: 'circle-slash', pending: 'circle-dashed' }[state] ?? 'check';
    const cls = `health-medlog__row${muted ? ' is-muted' : ''}${e.missed ? ' is-missed' : ''}`;
    const body = html`
        <i data-lucide="${icon}" aria-hidden="true"></i>
        <span class="health-medlog__med">${e.med}</span>
        <span class="health-medlog__time">${timeLabel}</span>
        <span class="health-medlog__status">${statusLabel}</span>`;
    if (!own) {
      return html`<li class=${cls}>${body}</li>`;
    }
    return html`<li class=${cls}>
        <button type="button" class="health-medlog__edit" data-medlog-edit="${e.id}"
                aria-label="${t('health.meds.log.correct', { medication: e.med, time: timeLabel })}, ${statusLabel}">
          ${body}
        </button>
      </li>`;
  });

  let foot: ReturnType<typeof html> | typeof nothing = nothing;
  if (history.loading && history.loaded && history.next) {
    // The button stays while the next page loads: it holds the focus and the place in the list.
    foot = html`<button type="button" class="btn btn--secondary health-medlog__more" aria-disabled="true" data-medlog-older>${t('common.loading')}</button>`;
  } else if (history.loading) {
    foot = html`<p class="health-medlog__note" role="status">${t('common.loading')}</p>`;
  } else if (history.error) {
    foot = html`<p class="health-medlog__note" role="alert">${t('health.meds.loadError')}</p>
      <button type="button" class="btn btn--secondary health-medlog__more" data-medlog-older>${t('common.retry')}</button>`;
  } else if (history.loaded && history.next) {
    foot = html`<button type="button" class="btn btn--secondary health-medlog__more" data-medlog-older>${t('health.meds.log.showOlder')}</button>`;
  } else if (history.loaded && !shown.length) {
    foot = html`<p class="health-medlog__note">${t('health.meds.log.empty')}</p>`;
  }

  return html`
    <details class="health-medlog" ?open=${history.open}>
      <summary>
        <span>${t('health.meds.logTitle')}</span>
        <i data-lucide="chevron-down" class="health-medlog__chevron" aria-hidden="true"></i>
      </summary>
      <ul class="health-medlog__list">${rows}</ul>
      ${foot}
    </details>`;
}

/**
 * Offene Dosis-Buchungen (#2069): Schluessel und Rumpf eines Versuchs, dessen
 * Antwort ausblieb, bis die Wiederholung durch ist. Regeln in
 * utils/health-meds.ts (createDoseAttempts).
 */
export const doseAttempts = createDoseAttempts();

/**
 * Bucht eine Dosis mit `Idempotency-Key`. Ein zweiter Tipp auf DIESELBE Aktion
 * nach einem Netz- oder Serverfehler schickt denselben Schluessel und denselben
 * Rumpf: kam der erste an, gibt der Server dessen Antwort zurueck, statt eine
 * zweite Dosis zu buchen und den Bestand ein zweites Mal abzuziehen.
 */
async function postDose(actionKey: string, path: string, buildBody: () => object, medId: number) {
  const { key, body } = doseAttempts.attempt(actionKey, buildBody, medId);
  try {
    const res = await api.post(path, body, { headers: { 'Idempotency-Key': key } });
    doseAttempts.settle(actionKey);
    return res;
  } catch (err) {
    doseAttempts.settle(actionKey, err as Parameters<typeof doseAttempts.settle>[1]);
    throw err;
  }
}

/**
 * Geplante Dosis genommen oder ausgelassen - aus dem Medikamente-Tab und aus
 * der Uebersicht, EIN Weg fuer beide.
 *
 * Dosis und Bestandsabzug sind EINE Anfrage (#2069): der Server bucht beides
 * in einer Transaktion. Vorher folgte ein zweites PATCH stock_qty, und
 * scheiterte es, stand die Dosis gebucht und der Bestand nicht gezaehlt.
 */
export function sendScheduledDose({ medId, logId, scheduleId, scheduledAt, dose, action }: { medId: number; logId: number | null; scheduleId: number | null; scheduledAt: string | null; dose: number | null; action: string }) {
  const deduct = action === 'take' && dose != null && Number.isFinite(dose) ? { stock_deduct: dose } : {};
  if (logId) {
    return postDose(`log:${logId}:${action}`, `/health/logs/${logId}/${action}`, () => deduct, medId);
  }
  return postDose(`dose:${medId}:${scheduleId ?? ''}:${scheduledAt ?? ''}:${action}`, `/health/medications/${medId}/logs`, () => {
    const body: { status: string; scheduled_at?: string; schedule_id?: number; dose_qty?: number; taken_at?: string } = { status: action === 'take' ? 'taken' : 'skipped' };
    if (scheduledAt) body.scheduled_at = scheduledAt;
    if (scheduleId) body.schedule_id = scheduleId;
    if (dose != null && Number.isFinite(dose)) body.dose_qty = dose;
    // Wanduhrzeit wie bei der Bedarfsdosis: `v.datetime` kuerzt den Wert auf
    // Minuten und wirft die Zone weg, aus 22:41 MESZ wuerde 20:41. Sichtbar
    // war das im Protokoll; seit ein Medikament Plan UND Bedarf haben kann,
    // rechnet auch der Countdown daraus - und zwar zwei Stunden daneben.
    if (action === 'take') body.taken_at = toLocalStamp();
    return { ...body, ...deduct };
  }, medId);
}

/** Der Name eines Medikaments aus Medikamente-Tab oder Uebersicht. */
export function medNameOf(medId: number) {
  return (meds.list ?? []).find((m) => m.id === medId)?.name
    ?? (overview.meds ?? []).find((m) => m.id === medId)?.name
    ?? '';
}

/**
 * DIE QUITTUNG EINER DOSIS (Critique R23, D6): "„Ibuprofen“ eingenommen."
 * statt "Eintrag aktualisiert.", mit Rueckgaengig. Das nimmt am Server Eintrag
 * UND Bestand zurueck (POST /logs/:id/undo): gutgeschrieben wird, was die
 * Buchung laut Antwort wirklich abzog (`stock_deducted`), nicht die Dosis.
 */
export function acknowledgeDose(booked: { data?: MedicationLogRow; stock_deducted?: number } | null, name: string, action: string) {
  const log = booked?.data;
  const sentence = name
    ? t(action === 'skip' ? 'health.meds.doseSkippedNamed' : 'health.meds.doseTakenNamed', { name })
    : t('health.meds.doseSaved');
  if (!log?.id || readOnly()) {
    showToast(sentence, 'success');
    return;
  }
  const credit = Number(booked!.stock_deducted) || 0;
  offerUndo({
    message: sentence,
    undo: async () => {
      await api.post(`/health/logs/${log.id}/undo`, credit > 0 ? { stock_credit: credit } : {});
      await reloadAfterSave(() => healthHooks.reloadMedViews!());
    },
    onError: (err) => reportError(err, 'health.meds.doseError', healthHooks.reloadMedViews, { fromDialog: false }),
  });
}

export async function handleDose(btn: HTMLButtonElement, action: string) {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const medId = Number(btn.dataset.medId);
  // Dieselbe Sperre wie bei der Bedarfsdosis: bei einem Medikament mit Plan UND
  // Bedarf stehen beide Knoepfe nebeneinander, und zwei angestossene Buchungen
  // sehen beide den alten Bestand.
  if (doseInFlight.has(medId)) return;
  const logId = btn.dataset.logId ? Number(btn.dataset.logId) : null;
  const scheduleId = btn.dataset.scheduleId ? Number(btn.dataset.scheduleId) : null;
  const scheduledAt = btn.dataset.scheduledAt || null;
  const dose = btn.dataset.dose !== '' ? Number(btn.dataset.dose) : null;

  setDoseBusy(medId, true);
  if (action === 'take') markDoseCheck(btn, true);
  try {
    const booked = await sendScheduledDose({ medId, logId, scheduleId, scheduledAt, dose, action });

    acknowledgeDose(booked, medNameOf(medId), action);
    // Beide Tabs, nicht nur dieser: ein Medikament kann Plan UND Bedarf haben,
    // und dann verschiebt auch die geplante Dosis den Countdown drueben.
    await reloadAfterSave(() => healthHooks.reloadMedViews!());
    setDoseBusy(medId, false);
  } catch (err) {
    console.error('[Health] dose error:', err);
    setDoseBusy(medId, false);
    markDoseCheck(btn, false);
    reportError(err, 'health.meds.doseError', healthHooks.reloadMedViews, { fromDialog: false });
  }
}
