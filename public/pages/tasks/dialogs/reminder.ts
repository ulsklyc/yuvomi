/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t, formatTime, timeSuffix, parseDateInput, parseTimeInput } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { fieldDefault, foreign } from '/utils/lit-draw.ts';
import { getSelectedUserIds } from '/components/user-multi-select.ts';
import { routineLeadLimitDays } from '/shared/routine.ts';
import { resolveReminderPreset, remindAtFromPreset, parseRemindAtAsUtc } from '/utils/reminder-offset.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { reminderAccess } from '../access.ts';
import type { Task } from '../types.ts';

/**
 * Der Zeitpunkt einer Erinnerung als lesbarer Text in der Anzeigezone.
 *
 * `remind_at` ist naiv-UTC ohne Zonen-Suffix und darf deshalb NICHT als String
 * weitergereicht werden - `zonedFields` laese ihn dann als Wanduhrzeit und
 * zeigte in einer gesetzten Haushaltszone die falsche Stunde an. Der Umweg
 * ueber `parseRemindAtAsUtc` macht daraus erst einen Zeitpunkt.
 */
export function reminderWhenText(reminder: any) {
  if (!reminder?.remind_at) return '';
  const at = parseRemindAtAsUtc(reminder.remind_at);
  if (Number.isNaN(at.getTime())) return '';
  return `${dateText(at)} ${formatTime(at)} ${timeSuffix()}`.trimEnd();
}

/**
 * DER DIALOG NENNT AUCH DEN ZUSTAND, DEN SEINE PRESETS NICHT ABBILDEN.
 *
 * Die Auswahl kennt nur Vorlaeufe, `remind_at` ist aber ein absoluter
 * Zeitpunkt. Wer die Faelligkeit VOR eine bestehende Erinnerung zieht, hat
 * keinen Vorlauf mehr, sondern einen Nachlauf - und den gab es in der Liste
 * nicht. Der Rueckfall lautete `offset_at_time`: der Dialog sagte „Zum
 * Startzeitpunkt", waehrend die Erinnerung Tage spaeter feuerte, und das
 * naechste Speichern rechnete aus dieser falschen Anzeige einen neuen
 * Zeitpunkt - die Erinnerung wanderte, ohne dass jemand sie angefasst hatte.
 *
 * Der Zustand bekommt deshalb einen eigenen Eintrag mit Warnton statt einer
 * Notluege. Er steht NUR in der Liste, wenn er gerade zutrifft (man waehlt ihn
 * nicht aus, man ist darin), bleibt danach aber im DOM, damit die Wahl
 * innerhalb des Dialogs umkehrbar ist: wer versehentlich einen Vorlauf
 * anklickt, findet den alten Zustand noch vor.
 *
 * Der gespeicherte Zeitpunkt reist im versteckten Feld mit, weil das Speichern
 * ihn braucht - es rechnet fuer diesen Eintrag NICHT, sondern reicht ihn durch.
 */
export function renderReminderSection(task: Task | null = null, reminder: any = null, defaultApplies = false) {
  const access = reminderAccess();
  // A reminder of the default setting is named as what it is, not rebuilt from
  // its time: left selected, saving writes nothing and it keeps following the
  // due date (#1036).
  const fromDefault = Boolean(reminder?.from_default);
  // GESPERRT WIRD NUR, WO ES ZUSTAND GIBT. `none` hat keinen (das Lesen
  // antwortet mit 403), aber `read` ohne Erinnerung genauso wenig: ein
  // gesperrter leerer Schalter ist keine Auskunft, sondern eine Tuer, die nie
  // aufgeht - im Anlege-Dialog, wo es die Aufgabe noch gar nicht gibt, und
  // ebenso an einer Aufgabe, an der nie eine Erinnerung hing. Beide Faelle
  // messbar in test:module-readonly-ui, beide waren in der ersten Fassung
  // dieses Riegels da (Review-Runde 1).
  if (access === 'none' || (access === 'read' && !reminder)) return nothing;
  // Ein gesperrter Abschnitt zeigt weiter, WAS eingestellt ist, und nimmt
  // nichts an: `disabled` an jedem Bedienelement. Der Riegel im Formular
  // (handleFormSubmit) haengt nicht daran - `checked` liesse sich auch an einem
  // disabled-Kaestchen ablesen -, er fragt reminderAccess() selbst.
  //
  // `disabled` nimmt die Felder auch aus der TAB-ORDNUNG - der gespeicherte
  // Wert ist dann sichtbar, aber per Tastatur nicht erreichbar. Fuer Knoepfe
  // kennt das Haus dafuer `aria-disabled` (layout.css `.btn[aria-disabled]`);
  // ein Kontrollkaestchen kann kein `readonly` tragen, ein `aria-disabled`-
  // Kaestchen bliebe also bedienbar und muesste im Skript zurueckgesetzt
  // werden. Das ist der Tausch, den diese Stelle bewusst macht.
  //
  // Die Hinweiszeile traegt `.task-field-hint` aus tasks.css und KEINE eigene
  // Klasse: derselbe Satz in derselben Rolle darf nicht dreimal verschieden
  // aussehen. (Der Kalender-Dialog hatte dafuer `.cal-field-hint`; seit
  // `.form-hint` global in layout.css steht, nimmt er diese.) Tragfaehig ist
  // das, weil BEIDE Wege in dieses Markup
  // tasks.css mitbringen - die Route /tasks laedt es als Seiten-Blatt, und
  // `openTaskById()` (Dashboard, Kalender) awaitet vorher `ensureTaskStyles()`.
  const locked = access === 'read';
  // `disabled` haengt auch am versteckten Transportfeld weiter unten, obwohl das
  // nichts annimmt. Der Riegel aus #1253 prueft die REGEL („jedes Feld des
  // Abschnitts"), nicht eine gepflegte Aufzaehlung - und genau deshalb hat er
  // das neu dazugekommene Feld gefunden. Ihn dafuer aufzuweichen hiesse, ihn
  // fuer das naechste Feld blind zu machen. Folgenlos ist es ohnehin: `.value`
  // laesst sich auch gesperrt lesen, und ohne Schreibrecht wird die Erinnerung
  // gar nicht erst gespeichert.
  // Die Faelligkeit, MIT DER dieser Dialog geoeffnet wurde, fuers Speichern -
  // dort entscheidet sie darueber, ob dieser Nutzer gerade ein Datum WEGRAEUMT
  // oder ob die Aufgabe schon ohne eines kam (Review-Runde 3). Sie reist am
  // Abschnitt mit, weil es ihn genau dann gibt, wenn eine gesperrte Erinnerung
  // haengt - kein zusaetzlicher Modulzustand, der neben dem Dialog altern
  // koennte.
  // A reminder of the default setting comes back with the next date: it is
  // no reason to hold the date.
  const lockedDue = locked && !fromDefault ? (task?.due_date ?? '') : undefined;
  const hasReminder = !!reminder;
  const resolved = fromDefault
    ? { preset: 'offset_default', amount: '1', unit: 'days' }
    : resolveReminderPreset(task, reminder);
  const showCustom = hasReminder && resolved.preset === 'offset_custom';
  const afterDue = hasReminder && resolved.preset === 'offset_after_due';
  const whenText = afterDue ? reminderWhenText(reminder) : '';

  const opt = (value: string, key: string) =>
    html`<option value="${value}" ?selected=${resolved.preset === value}>${t(key)}</option>`;
  const unit = (value: string, key: string) =>
    html`<option value="${value}" ?selected=${resolved.unit === value}>${t(key)}</option>`;

  return html`
    <div class="reminder-section" data-locked-due=${lockedDue ?? nothing}>
      <div class="reminder-section__header">
        ${foreign(formSwitchRowHtml({ label: t('reminders.enableLabel'), checked: hasReminder, disabled: locked, attrs: { id: 'reminder-toggle' } }))}
      </div>
      ${locked ? html`<p class="task-field-hint">${t('reminders.readOnlyNotice')}</p>` : nothing}
      ${defaultApplies && !task && !locked ? html`<p class="task-field-hint">${t('tasks.defaultReminderApplies')}</p>` : nothing}
      <div id="reminder-fields" class="reminder-fields" style=${hasReminder ? nothing : 'display:none'}>
        <div class="form-group">
          <label class="label" for="reminder-offset">${t('reminders.offsetLabel')}</label>
          <select class="input" id="reminder-offset" ?disabled=${locked}>
            <option value="offset_none">${t('reminders.offsetNone')}</option>
            ${fromDefault ? html`<option value="offset_default" selected>${t('reminders.offsetDefault', { when: reminderWhenText(reminder) })}</option>` : nothing}
            ${afterDue ? html`<option value="offset_after_due" selected>${t('reminders.offsetAfterDue')}</option>` : nothing}
            ${opt('offset_at_time', 'reminders.offsetAtTime')}
            ${opt('offset_15m', 'reminders.offset15min')}
            ${opt('offset_1h', 'reminders.offset1hour')}
            ${opt('offset_1d', 'reminders.offset1day')}
            ${opt('offset_2d', 'reminders.offset2days')}
            ${opt('offset_1w', 'reminders.offset1week')}
            ${opt('offset_2w', 'reminders.offset2weeks')}
            ${opt('offset_custom', 'reminders.offsetCustom')}
          </select>
          <p class="task-field-hint field-hint--warn" id="reminder-after-due-warning" role="status" ?hidden=${!afterDue}><i data-lucide="alert-triangle" aria-hidden="true"></i><span>${t('reminders.afterDueHint', { when: whenText })}</span></p>
          <input type="hidden" id="reminder-stored-at" ${fieldDefault(reminder?.remind_at ?? '')} ?disabled=${locked}>
        </div>
        <div class="modal-grid modal-grid--2" id="reminder-custom-fields" style="${showCustom ? '' : 'display:none'};margin-top:var(--space-3)">
          <div class="form-group">
            <label class="label" for="reminder-custom-amount">${t('reminders.customAmountLabel')}</label>
            <input class="input" type="number" min="1" step="1" id="reminder-custom-amount" ${fieldDefault(String(resolved.amount))} ?disabled=${locked}>
          </div>
          <div class="form-group">
            <label class="label" for="reminder-custom-unit">${t('reminders.customUnitLabel')}</label>
            <select class="input" id="reminder-custom-unit" ?disabled=${locked}>
              ${unit('minutes', 'reminders.customMinutes')}
              ${unit('hours', 'reminders.customHours')}
              ${unit('days', 'reminders.customDays')}
              ${unit('weeks', 'reminders.customWeeks')}
            </select>
          </div>
        </div>
      </div>
    </div>`;
}

const LEAD_DAYS: [string, number][] = [['offset_1d', 1], ['offset_2d', 2], ['offset_1w', 7], ['offset_2w', 14]];

/**
 * A routine (#1713) offers only leads that can ring: "1 day before" on a daily
 * one is over when its turn begins. A lead that is already chosen stays in the
 * list, so nothing changes under the hand.
 * @param rule  the rule of the routine, or null for any other task
 */
export function limitReminderLeads(panel: HTMLElement, rule: string | null) {
  const limit = rule ? routineLeadLimitDays(rule) : Infinity;
  const select = panel.querySelector<HTMLSelectElement>('#reminder-offset');
  for (const [value, days] of LEAD_DAYS) {
    const option = select?.querySelector<HTMLOptionElement>(`option[value="${value}"]`);
    // `disabled` next to `hidden`: the picker of iOS shows a hidden option.
    if (option) option.hidden = option.disabled = days >= limit && select?.value !== value;
  }
}

/**
 * Das Preset, das die Auswahl nach einer Aenderung der Faelligkeit zeigen muss.
 *
 * DER ZUSTAND KANN SICH IM DIALOG HEILEN, und dann darf die Beschriftung nicht
 * stehenbleiben. „Nach der Faelligkeit" ist keine Eigenschaft der Erinnerung,
 * sondern das VERHAELTNIS zweier Zeitpunkte - schiebt jemand die Faelligkeit
 * nach hinten (der naheliegende Weg, das Problem zu beheben), liegt die
 * Erinnerung wieder davor, und der Dialog behauptete sonst weiter einen
 * Nachlauf. Das waere derselbe Fehler, den dieser Abschnitt beseitigen soll,
 * nur in die andere Richtung.
 *
 * Neu aufgeloest wird NUR, solange die Auswahl noch auf `offset_after_due`
 * steht. Wer selbst einen Vorlauf gewaehlt hat, hat entschieden; ihm die Wahl
 * beim naechsten Tastendruck im Datumsfeld umzustellen, waere Bevormundung.
 *
 * ES IST DIE GANZE AUFLOESUNG, NICHT NUR DAS PRESET. Ein geheilter Zustand
 * landet fast immer auf `offset_custom` - ein Datum ohne Uhrzeit faellt auf
 * 23:59:59, und der Abstand dorthin trifft selten einen runden Vorlauf. Nur die
 * Auswahl umzustellen, hiesse die Felder darunter auf ihrem Render-Stand stehen
 * zu lassen: die Auswahl saegte „Benutzerdefiniert", darunter staenden 1 Tag,
 * und das Speichern verschoebe die Erinnerung doch - derselbe Schaden, in einem
 * neuen Gewand. Das Heilen macht deshalb genau das, was das Oeffnen tut.
 *
 * @param {string} currentValue aktueller Wert der Auswahl
 * @returns {{preset: string, amount: string, unit: string}|null} die neue
 *          Auffuellung, oder null wenn nichts umzustellen ist
 */
export function afterDueResolution(currentValue: string, { dueDate = '', dueTime = null, storedRemindAt = null }: { dueDate?: string; dueTime?: string | null; storedRemindAt?: string | null } = {}) {
  if (currentValue !== 'offset_after_due') return null;
  if (!dueDate || !storedRemindAt) return null;
  const resolved = resolveReminderPreset(
    { due_date: dueDate, due_time: dueTime },
    { remind_at: storedRemindAt },
  );
  return resolved.preset === 'offset_after_due' ? null : resolved;
}

/**
 * Der Zeitpunkt, den der ausgefuellte Erinnerungs-Abschnitt ergibt.
 *
 * DIE NAHT ZWISCHEN MARKUP UND SPEICHERN, und sie steht bewusst als eigene
 * Funktion da: welche Felder `renderReminderSection` schreibt und welche das
 * Speichern liest, war vorher nur im Quelltext behauptet und an keiner Stelle
 * messbar. Ein Test kann hier das ECHTE Markup vorne hineingeben und den
 * Zeitpunkt hinten herausnehmen.
 *
 * Gerechnet wird in `remindAtFromPreset` - hier steht nur, was hineingeht. Der
 * Zustand „liegt nach der Faelligkeit" hat keinen Vorlauf, aus dem sich etwas
 * rechnen liesse; er reicht den gespeicherten Zeitpunkt durch und laesst die
 * Erinnerung damit stehen, wo sie steht.
 *
 * @returns {string|null} naiv-UTC `remind_at`, oder null bei „keine" bzw. einer
 *          unbrauchbaren Eingabe
 */
export function reminderRemindAtFromForm(form: HTMLFormElement, { dueDate, dueTime = null }: { dueDate?: string; dueTime?: string | null } = {}) {
  const preset = form.querySelector<HTMLSelectElement>('#reminder-offset')?.value || 'offset_none';
  if (preset === 'offset_none' || preset === 'offset_default') return null;
  return remindAtFromPreset(preset, {
    dueDate,
    dueTime,
    amount: form.querySelector<HTMLInputElement>('#reminder-custom-amount')?.value,
    unit: form.querySelector<HTMLSelectElement>('#reminder-custom-unit')?.value || 'days',
    storedRemindAt: form.querySelector<HTMLInputElement>('#reminder-stored-at')?.value || null,
  });
}

// --------------------------------------------------------
// Modal-Verwaltung (delegiert an Shared Modal-System)
// --------------------------------------------------------

// Zwei Hinweise an der Sichtbarkeit, beide warnen nur und aendern nichts
// (dieselbe Regel wie im Termin-Dialog, pages/calendar/):
// - „Nur Zugewiesene" ohne Person: dann sieht faktisch nur der Ersteller den
//   Eintrag (#474 Guard).
// - „Nur ich" mit mindestens einer anderen Person als dem Ersteller: die Zugewiesenen sehen den Eintrag
//   nicht. Die Kombination bleibt erlaubt und die
//   Zuweisung stehen - Bestandsdaten und API-Clients fuehren sie.
export function wireVisibilityWarning(panel: HTMLElement, selectSel: string, msName: string, warnSel: string, privateWarnSel: string, creatorId: number | null = null, poolMsName: string | null = null) {
  const select = panel.querySelector<HTMLSelectElement>(selectSel);
  const warn   = panel.querySelector<HTMLElement>(warnSel);
  if (!select || !warn) return;
  const privateWarn = privateWarnSel ? panel.querySelector<HTMLElement>(privateWarnSel) : null;
  const ms = panel.querySelector<HTMLElement>(`.user-ms[data-ms-name="${msName}"]`);
  // #1763: eine Rotation rotiert die naechste Instanz an ein Pool-Mitglied -
  // bliebe die Warnung an den aktuellen Zustaendigen haengen, warnte sie still
  // am Fall vorbei: ein privater Plan, der an jemanden rotiert, der ihn nicht
  // sehen kann, ist der genaue Fehlerfall. Der Pool zaehlt bei der
  // Privat-Warnung mit; die Zuordnungs-Warnung bleibt pro Instanz (sie meint
  // die aktuellen Zustaendigen).
  const poolMs = poolMsName ? panel.querySelector<HTMLElement>(`.user-ms[data-ms-name="${poolMsName}"]`) : null;
  const update = () => {
    const ids = getSelectedUserIds(panel, msName).map(Number);
    warn.hidden = !(select.value === 'assignees' && ids.length === 0);
    // Wer den Eintrag angelegt hat, sieht ihn auch als „Nur ich": gezaehlt
    // werden nur die anderen. Massgeblich ist `created_by` des Eintrags, nicht
    // wer ihn gerade bearbeitet; ein neuer gehoert dem angemeldeten Konto.
    const seen = poolMsName ? [...ids, ...getSelectedUserIds(panel, poolMsName).map(Number)] : ids;
    const others = creatorId == null ? seen : seen.filter((id) => id !== Number(creatorId));
    if (privateWarn) privateWarn.hidden = !(select.value === 'private' && others.length > 0);
    // Die Sichtbarkeit steht unter „Weitere Einstellungen", die Personen
    // darueber: aufklappen, nie zuklappen.
    const shown = [warn, privateWarn].find((el) => el && !el.hidden);
    shown?.closest('details')?.setAttribute('open', '');
  };
  select.addEventListener('change', update);
  ms?.addEventListener('click', () => setTimeout(update, 0));
  poolMs?.addEventListener('click', () => setTimeout(update, 0));
  update();
}

/**
 * Der Countdown-Schalter haengt an der Faelligkeit (#647).
 *
 * GESPERRT UND NICHT NUR BESCHRIFTET. Die Hilfszeile sagte „Braucht ein
 * Faelligkeitsdatum" und der Schalter liess sich trotzdem setzen: gespeichert
 * wurde `countdown: 1` bei `due_date: null`, der Toast meldete Erfolg, und der
 * Eintrag erschien nie auf der Uebersicht. Ein Hinweis erklaert einen Fehler,
 * er verhindert ihn nicht.
 *
 * Der Haken wird beim Sperren MITGENOMMEN, nicht stehengelassen: ein
 * abgehakter, grauer Schalter behauptet einen Zustand, den der Server nicht
 * kennt. Wer die Faelligkeit wieder setzt, findet ihn aus - das ist ehrlicher
 * als ein Haken, der zurueckkommt, ohne dass jemand ihn gesetzt hat.
 *
 * `yuvomi-datepicker` meldet seine Aenderung als `change` am eigenen Element;
 * `input` kommt aus dem inneren Feld beim Tippen. Beide anhoeren, sonst haengt
 * der Schalter je nach Bedienweg (Kalenderblatt vs. Tastatur) hinterher.
 */
export function wireCountdownGate(panel: HTMLElement) {
  const toggle = panel.querySelector<HTMLInputElement>('#task-countdown');
  const due    = panel.querySelector<HTMLInputElement>('#task-due-date');
  const warn   = panel.querySelector<HTMLElement>('#task-countdown-warning');
  if (!toggle || !due) return;
  // DIE WARNUNG ANTWORTET AUF EINEN VERSUCH, sie kuendigt keinen an (Critique
  // 2026-09-26): sie stand orange auf jedem frischen Formular, bevor jemand
  // irgendetwas eingegeben hatte - eine Fehlermeldung ohne Fehler. Sie
  // erscheint jetzt, wenn jemand den gesperrten Schalter antippt, oder wenn
  // das Entfernen der Faelligkeit einen gesetzten Haken mitnimmt; beides ist
  // ein Moment, in dem jemand wissen will, warum. Der gesperrte Schalter
  // selbst und die Hilfszeile darunter bleiben die stille Auskunft.
  let asked = false;
  const update = () => {
    const hasDue = !!parseDateInput(due.value || '');
    if (!hasDue && toggle.checked) {
      toggle.checked = false;
      asked = true;
    }
    toggle.disabled = !hasDue;
    if (warn) warn.hidden = hasDue || !asked;
  };
  // Ein gesperrtes Feld meldet keinen Klick, sein Label schon - der Tipp auf
  // Bahn oder Text landet dort.
  toggle.closest?.('label')?.addEventListener('click', () => {
    if (!toggle.disabled) return;
    asked = true;
    update();
  });
  due.addEventListener('change', update);
  due.addEventListener('input', update);
  update();
}

/**
 * Haelt Auswahl und Warnton am ZUSTAND, nicht am Ladezeitpunkt.
 *
 * Zwei Wege fuehren hierher: wer die Auswahl verlaesst, hat das Problem
 * entschieden und soll den Warnton nicht mehr sehen (wer zurueckgeht, wieder);
 * und wer die Faelligkeit verschiebt, aendert das Verhaeltnis, aus dem der
 * Zustand ueberhaupt entsteht. Beide enden in derselben Regel, damit sie nicht
 * auseinanderlaufen koennen.
 */
export function syncReminderAfterDue(panel: HTMLElement) {
  const offset = panel.querySelector<HTMLSelectElement>('#reminder-offset');
  const warn   = panel.querySelector<HTMLElement>('#reminder-after-due-warning');
  if (!offset) return;
  // EIN GESPERRTER ABSCHNITT WIRD AUCH HIER NICHT ANGEFASST. Das
  // Faelligkeitsdatum gehoert dem Aufgaben-Modul und ist mit `calendar: read`
  // bedienbar, die Erinnerung daneben nicht - ein Feld, das sich unter der Hand
  // aendert, obwohl es gesperrt ist, behauptete einen gespeicherten Zustand,
  // den es nicht gibt (das Speichern fasst die Erinnerung ohne Schreibrecht
  // gar nicht an). Gelesen wird der Riegel, den `renderReminderSection` schon
  // gesetzt hat, statt die Rechtefrage ein zweites Mal zu stellen.
  if (offset.disabled) return;
  const next = afterDueResolution(offset.value, {
    dueDate: parseDateInput(panel.querySelector<HTMLInputElement>('#task-due-date')?.value || ''),
    dueTime: parseTimeInput(panel.querySelector<HTMLInputElement>('#task-due-time')?.value || '') || null,
    storedRemindAt: panel.querySelector<HTMLInputElement>('#reminder-stored-at')?.value || null,
  });
  // Nur schreiben, wenn die Auswahl den Eintrag auch fuehrt - sonst faende der
  // Browser ihn nicht und setzte die Auswahl stillschweigend auf den ersten:
  // aus „1 Tag vorher" wuerde „Keine", und das Speichern loeschte die
  // Erinnerung.
  if (next && [...offset.options].some((o) => o.value === next.preset)) {
    offset.value = next.preset;
    const amount = panel.querySelector<HTMLInputElement>('#reminder-custom-amount');
    const unit   = panel.querySelector<HTMLSelectElement>('#reminder-custom-unit');
    const custom = panel.querySelector<HTMLElement>('#reminder-custom-fields');
    if (amount) amount.value = next.amount;
    if (unit) unit.value = next.unit;
    // Ein programmatisch gesetzter Wert loest KEIN `change` aus, der Listener
    // daneben blendet die Felder also nicht ein. Hier steht es deshalb selbst.
    if (custom) custom.style.display = next.preset === 'offset_custom' ? '' : 'none';
  }
  if (warn) warn.hidden = offset.value !== 'offset_after_due';
}

/**
 * Die Faelligkeit aendert das Verhaeltnis, aus dem „nach der Faelligkeit"
 * entsteht - beide Felder werden gehoert, `change` wie `input`, aus demselben
 * Grund wie bei `wireCountdownGate`: sonst haengt die Anzeige je nach
 * Bedienweg (Kalenderblatt vs. Tastatur) hinterher.
 */
export function wireReminderAfterDue(panel: HTMLElement) {
  for (const sel of ['#task-due-date', '#task-due-time']) {
    const field = panel.querySelector<HTMLElement>(sel);
    if (!field) continue;
    field.addEventListener('change', () => syncReminderAfterDue(panel));
    field.addEventListener('input', () => syncReminderAfterDue(panel));
  }
}
