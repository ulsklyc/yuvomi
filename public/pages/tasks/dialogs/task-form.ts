/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { renderRRuleFields } from '/rrule-ui.ts';
import { html, nothing } from 'lit-html';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { fieldDefault, foreign } from '/utils/lit-draw.ts';
import { t, getLocale, formatDateInput, formatTimeInput } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { renderMarkdownToolbar } from '/utils/markdown-toolbar.ts';
import { renderUserMultiSelect } from '/components/user-multi-select.ts';
import { withChosenPeople } from '/utils/people-picker.ts';
import { renderDocumentAttachField } from '/components/document-attach.ts';
import { isSoloHousehold, hidesPrivacyControls } from '/utils/household.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { PRIORITIES, STATUSES, FALLBACK_CATEGORY } from '/utils/task-fields.ts';
import { state } from '../state.ts';
import type { Task, TaskUser } from '../types.ts';
import { catLabel } from '../common.ts';
import { syncTargetField } from './sync-target.ts';
import { renderReminderSection } from './reminder.ts';
import { renderDueClear } from './due-clear.ts';
import { renderRotationSection } from './rotation.ts';
import { quickAddHintText } from '/utils/quick-add/ui.ts';

/**
 * Was hinter „Weitere Einstellungen" des Aufgabendialogs liegt, als Hinweis
 * unter dem Aufklapper (DESIGN.md: „Weitere Einstellungen nennt, was dahinter
 * liegt"; A3 P1-2). Dieselbe Bauart wie eventAdvancedTopics() im Kalender.
 */
export function taskAdvancedTopics({ privacy = true, recurrence = false, rotation = false, reminder = false, countdown = false } = {}) {
  const topics = [
    t('tasks.startDateLabel'),
    countdown ? t('dashboard.countdownTitle') : null,
    t('tasks.pointsLabel'),
    t('tasks.tagsLabel'),
    t('tasks.statusLabel'),
    privacy ? t('common.visibility.label') : null,
    t('tasks.documentsLabel'),
    // Nur solange sie leer hinter dem Aufklapper liegen (R16) - der Hinweis
    // nennt, was dahinter IST, nicht was dort sein koennte.
    recurrence ? t('rrule.labelRepeat') : null,
    // Rotation reist mit der Wiederholung ein und aus (siehe
    // renderRotationSection) - also nennt der Hinweis sie genau dann, wenn er
    // die Wiederholung nennt.
    rotation ? t('tasks.rotationLabel') : null,
    reminder ? t('reminders.sectionTitle') : null,
  ].filter(Boolean);
  try {
    return new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(topics as string[]);
  } catch {
    return topics.join(', ');
  }
}

export function renderModalContent({ task = null, users = [], reminder = null }: { task?: Task | null; users?: TaskUser[]; reminder?: any } = {}) {
  const isEdit = !!task;

  const selectedIds = task?.assigned_users?.map((u) => u.id) ?? (task?.assigned_to ? [task.assigned_to] : []);
  // Wen der Zustaendigen-Picker anbietet: die Mitglieder und wer schon an der
  // Aufgabe steht. Versteckt wird er nur, wenn darin wirklich eine Person steht.
  const assigneePeople = withChosenPeople(users, task?.assigned_users as any) as any;
  const visibility = isEdit ? (task?.visibility || 'all') : (state.defaultVisibility || 'all');
  const locked = isEdit ? !!task?.locked : (state.defaultLocked === true);

  const selectedCat = task?.category ?? FALLBACK_CATEGORY;
  const categoryOptions = state.categories.map((c) =>
    html`<option value="${c.key}" ?selected=${selectedCat === c.key}>${catLabel(c.key)}</option>`
  );

  const priorityOptions = PRIORITIES().map((p) =>
    html`<option value="${p.value}" ?selected=${(task?.priority ?? 'none') === p.value}>${p.label}</option>`
  );

  // Punkte neuer Aufgaben mit dem Haushalt-Standard vorbelegen (#578).
  const prefillPoints = !isEdit && state.defaultPoints > 0 ? state.defaultPoints : 0;
  const pointsValue = isEdit
    ? (Number(task?.points) > 0 ? Number(task!.points) : '')
    : (prefillPoints || '');

  /* WAS IN DER SEKTION STEHT, NENNT IHRE ZUSAMMENFASSUNG - dann muss sie nicht
   * auf (Critique 2026-08-10, P1 „Enterprise-SaaS-Antireferenz").
   *
   * Das Formular mass 29 Labels und `scrollHeight 1410` in `clientHeight 528`,
   * also 2,7 Bildschirme, um eine Aufgabe zu aendern - die haeufigste Handlung
   * der App auf ihrem ueberladensten Screen. Die progressive Offenlegung war
   * dabei nicht etwa nicht gebaut: sie war gebaut und abgeschaltet, und der
   * Schalter war diese eine Zeile.
   *
   * `advancedFieldsOpen` verlangte „einen Wert abseits der Defaults", zaehlte
   * dazu aber `category !== FALLBACK_CATEGORY`. Eine Kategorie hat fast jede
   * Aufgabe - die Bedingung war also praktisch immer wahr, und die Sektion kam
   * praktisch immer offen. Eine Regel, die jeden Fall zur Ausnahme erklaert,
   * hat keine Ausnahme mehr.
   *
   * Der Grund hinter der Bedingung war richtig: ein gesetzter Wert darf nicht
   * unsichtbar sein. Nur ist Aufklappen dafuer die teuerste Antwort. Das Muster
   * fuer die billige stand schon zwei Zeilen weiter unten - bei den
   * vorbelegten Punkten, wo der Aufklapper ZU blieb und die Zusammenfassung den
   * Wert nannte. Es gilt jetzt fuer alle Sekundaerfelder.
   *
   * Die Beschreibung traegt die Zusammenfassung nicht: sie ist Freitext, und
   * eine gekuerzte Notiz im Summary waere eine schlechtere Notiz. Sie steht
   * deshalb OBEN beim Titel - Titel und Notiz sichtbar, alles andere hinter
   * einem Einstieg, genau wie Apple Erinnerungen es haelt. */
  // Der Anfangswert des Statusfelds. Ein Bestandswert ausserhalb der Liste
  // (bis v1.86.2 stand 'archived' darin) faellt auf den ersten Status zurueck -
  // vorher waehlte in dem Fall der Browser die erste Option, waehrend die
  // Zusammenfassung noch den alten Wert nannte.
  const statusValue = STATUSES().find((s) => s.value === task?.status)?.value ?? STATUSES()[0].value;

  // Prioritaet und Kategorie stehen nicht mehr in der Zusammenfassung: sie
  // stehen offen im Hauptteil (A3 P1-2, siehe unten).
  const advancedSummary = [];
  if (isEdit && task!.start_date) advancedSummary.push(dateText(task!.start_date));
  const summaryPoints = isEdit ? Number(task!.points) : prefillPoints;
  if (summaryPoints > 0) advancedSummary.push(t('tasks.pointsSummary', { count: summaryPoints }));
  if (isEdit && task!.tags?.length) advancedSummary.push(task!.tags.join(', '));
  // Der Schwanz hinter dem Aufklapper ist eingezogen (Critique 2026-08-31):
  // Status, Sync-Ziel, Sichtbarkeit, Sperre und Anhaenge standen als offene
  // Feldgruppen NACH der Sektion - dieselbe Sorte Sekundaerfeld, nur an der
  // Regel vorbei. Sie stehen jetzt darin, und gesetzte Werte nennt die
  // Zusammenfassung, wie bei allen anderen. (Sync-Ziel fehlt in der Summary:
  // sein Anzeigename kommt asynchron aus /tasks/sync-targets.)
  if (statusValue !== STATUSES()[0].value) {
    advancedSummary.push(STATUSES().find((s) => s.value === statusValue)!.label);
  }
  if (!hidesPrivacyControls('tasks') && visibility !== 'all') advancedSummary.push(t(`common.visibility.${visibility}`));
  if (!hidesPrivacyControls('tasks') && locked) advancedSummary.push(t('tasks.lockedBadge'));
  if (task?.documents?.length) advancedSummary.push(task!.documents.map((d: any) => d.name).join(', '));

  const advancedLabel = advancedSummary.length
    ? `${t('modal.moreDetails')} · ${advancedSummary.join(' · ')}`
    : undefined;
  /* WIEDERHOLUNG UND ERINNERUNG LIEGEN HINTER DEM AUFKLAPPER, SOLANGE SIE LEER
   * SIND (Critique 2026-10-05, R16). Beide standen offen unter ihm - eine
   * Auswahl "Keine" samt Hinweis und ein ausgeschalteter Schalter, zusammen
   * rund 200px fuer zwei Angaben, die die meisten Aufgaben nicht tragen. Ein
   * GESETZTER Wert bleibt offen an seinem alten Platz: beim Bearbeiten darf
   * nichts Gesetztes versteckt sein, und eine Serie in eine Zusammenfassung zu
   * kuerzen hiesse, ihre Regel zu verschweigen. Der Abschnitt selbst entfaellt
   * ohne Recht (`renderReminderSection` liefert dann nichts). */
  // Creating from the routines tab starts as a daily routine (#1713).
  const newRoutine = !task && state.viewMode === 'routines' && window.location.pathname === '/tasks';
  const rule = newRoutine ? 'FREQ=DAILY' : task?.recurrence_rule;
  const recurrenceHtml = renderRRuleFields('task', rule, {
    allowFromCompletion: true,
    fromCompletion: !!task?.recurrence_from_completion,
    // AUSDRUECKLICH FALSE, nicht weggelassen (#960). Eine Aufgabe ist eine
    // Zeile mit einem Faelligkeitsdatum, das Liste, Ueberfaelligkeit und
    // Countdown direkt lesen - sie wird nicht wie eine Kalenderserie vom
    // Startdatum aus expandiert. Der Monatsletzten-Hinweis muss das sagen,
    // sonst verspricht er einen Termin, den es hier nicht gibt.
    expandsFromStart: false,
  });
  const reminderSection = renderReminderSection(task, reminder);
  // Rotation und Wiederholung sind ein Paar: derselbe Platz, dasselbe Ein- und
  // Ausklappen (renderRotationSection erklaert die Regel).
  const rotationSection = renderRotationSection(users, task);
  const recurrenceTucked = !rule;
  // A subtask and a task kept in a CalDAV list cannot be routines.
  const routineOn = newRoutine || Boolean(task?.is_routine);
  const selectedArea = task?.area_id != null ? String(task.area_id) : '';
  const routineField = task?.parent_task_id || task?.external_source === 'caldav' ? nothing : html`
      <div class="form-group" id="task-routine-row" ?hidden=${!rule}>
        ${foreign(formSwitchRowHtml({
          label: t('tasks.routineToggle'), checked: routineOn,
          hint: t('tasks.routineHint'), hintId: 'task-routine-hint', attrs: { id: 'task-routine', name: 'routine' },
        }))}
      </div>
      <div class="form-group" id="task-area-row" ?hidden=${!rule || !routineOn}>
        <label class="label" for="task-area">${t('tasks.routineAreaLabel')}</label>
        <select class="input" id="task-area" name="area_id" data-selected="${selectedArea}">
          <option value="" ?selected=${selectedArea === ''}>${t('tasks.routineAreaNone')}</option>
          ${state.routineAreas.map((area) =>
            html`<option value="${area.id}" ?selected=${selectedArea === String(area.id)}>${area.name}</option>`
          )}
        </select>
      </div>`;
  const reminderTucked = !reminder && reminderSection !== nothing;
  const advancedHint = taskAdvancedTopics({
    countdown: !task?.countdown,
    privacy: !hidesPrivacyControls('tasks'),
    recurrence: recurrenceTucked,
    // Nur wenn der Abschnitt wirklich existiert (R16): der Hinweis nennt, was
    // dahinter IST - im Ein-Personen-Haushalt baut renderRotationSection kein
    // Feld, also darf die Zeile auch keines versprechen.
    rotation: recurrenceTucked && rotationSection !== nothing,
    reminder: reminderTucked,
  });

  // DER COUNTDOWN LIEGT HINTER DEM AUFKLAPPER, SOLANGE ER AUS IST (R19,
  // Critique 2026-10-16: "Aufgabe bearbeiten" mobil 1027px Formular in 591px).
  // Dieselbe Regel wie Wiederholung und Erinnerung (R16): ein GESETZTER
  // Schalter bleibt offen an seinem Platz, beim Bearbeiten ist nichts
  // Gesetztes versteckt. #647 stellte ihn in den Hauptteil, damit man ihn
  // findet - das leistet jetzt die Zeile des Aufklappers, die ihn nennt.
  const countdownTucked = !task?.countdown;
  const countdownField = html`
      <!-- #647: die Haelfte, die @jamespurnama1 beschrieben hat. Fuehrerschein
           und Luftfilter sind keine Termine, und ihre Ruecksetzung haengt an
           einer DAUER, nicht an einem Datum - das ist genau eine wiederkehrende
           Aufgabe „ab Erledigung" (#658), die es hier schon gibt. Der Schalter
           haengt deshalb an der Aufgabe und nicht an einem dritten Objekt.
           Ausgeschaltet steht er seit R19 hinter dem Aufklapper, dessen Zeile
           ihn nennt (countdownTucked oben). -->
      <div class="form-group">
        ${foreign(formSwitchRowHtml({
          label: t('tasks.countdownToggle'), checked: Boolean(task?.countdown),
          hint: t('tasks.countdownHint'), hintId: 'task-countdown-hint', attrs: { id: 'task-countdown', name: 'countdown' },
        }))}
        <!-- DER SCHALTER SPERRT SICH SELBST, statt sich auf die Zeile darueber
             zu verlassen. Ein Hinweis ist keine Fehlervermeidung: ohne
             Faelligkeit war der Schalter voll bedienbar, speicherte, meldete
             „Aufgabe erstellt." - und der Countdown erschien nie. Wer sich
             darauf verlaesst, erfaehrt es, wenn die Frist vorbei ist. -->
        <p class="task-field-hint field-hint--warn" id="task-countdown-warning" role="status" hidden><i data-lucide="alert-triangle" aria-hidden="true"></i><span>${t('tasks.countdownNeedsDue')}</span></p>
      </div>`;

  const advancedFields = advancedFieldsSection({
    task, pointsValue, prefillPoints, statusValue, visibility, locked,
    countdownTucked, countdownField, recurrenceTucked, recurrenceHtml, routineField, rotationSection, reminderTucked, reminderSection,
  });

  return html`
    <form id="task-form" class="form-stack" novalidate>
      <input type="hidden" id="task-id" ${fieldDefault(String(task?.id ?? ''))}>
      ${isEdit ? nothing : html`<button type="button" class="btn btn--ghost task-form__from-template" data-action="from-template">
        <i data-lucide="copy" class="icon-md" aria-hidden="true"></i>${t('tasks.newFromTemplate')}
      </button>`}

      <div class="form-group">
        <div class="form-field">
          <label class="label" for="task-title">${t('tasks.titleLabel')}${foreign(REQUIRED_MARK)}</label>
          <input class="input" type="text" id="task-title" name="title"
                 required autocomplete="off" placeholder="${t('tasks.titlePlaceholder')}" ${fieldDefault(task?.title ?? '')}>
          <div class="form-field__error">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                 stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/>
                 <line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12" y2="16.01"/>
            </svg>
            ${t('common.required')}
          </div>
        </div>
        ${isEdit ? nothing : html`
          <p class="form-hint" id="task-quick-add-hint">${quickAddHintText('task')}</p>
          <div class="quick-add-proposal" id="task-quick-add-proposal" role="status" aria-live="polite" hidden></div>
        `}
      </div>

      ${/* FAELLIGKEIT UND UHRZEIT IN EINER ZEILE, AUCH AM TELEFON (R22 D17).
          * `modal-grid--2` fiel unter 480px Modalbreite einspaltig: zwei volle
          * Zeilen fuer ein Datum und eine Uhrzeit, und die Personen rutschten
          * unter die Falz. `.form-pair` misst die Spalten (8rem passen zweimal
          * ins 364px-Sheet) und faellt erst einspaltig, wenn das nicht mehr
          * geht. `modal-grid` bleibt fuer seinen Rhythmus (die Gruppen darin
          * ohne eigenen Rand, layout.css); die Spalten setzt `.form-pair`, das
          * im Blatt danach steht. */ nothing}
      <div class="modal-grid form-pair">
        <div class="form-group">
          <label class="label" for="task-due-date">${t('tasks.dueDateLabel')}</label>
          <yuvomi-datepicker type="date" id="task-due-date" name="due_date"
                 value="${formatDateInput(task?.due_date)}"></yuvomi-datepicker>
        </div>
        <div class="form-group">
          <label class="label" for="task-due-time">${t('tasks.dueTimeLabel')}</label>
          <yuvomi-datepicker type="time" id="task-due-time" name="due_time"
                 value="${formatTimeInput(task?.due_time ?? '')}"></yuvomi-datepicker>
          <p class="task-field-hint" id="task-due-time-reminder" role="status" hidden></p>
        </div>
      </div>
      ${renderDueClear(task, reminder)}

      <!-- „Zugewiesen an" bot einer Solo-Nutzerin eine Chip-Reihe mit ihr selbst
           und „- Niemand -" (Critique 2026-08-10). Das Feld bleibt im DOM und
           behaelt seinen Wert, es wird nur verborgen - der Absende-Pfad liest
           es unveraendert (utils/household.js). -->
      <div class="form-group" ?hidden=${isSoloHousehold() && assigneePeople.length <= 1}>
        ${foreign(renderUserMultiSelect(assigneePeople, selectedIds, 'task_assigned', 'tasks.assignedLabel'))}
      </div>

      ${countdownTucked ? nothing : countdownField}

      ${/* PRIORITAET UND KATEGORIE IM HAUPTTEIL, als kompakte Zeile (A3 P1-2).
          * Die Liste ist standardmaessig nach Kategorie gruppiert; wer sie
          * hinter „Weitere Einstellungen" nicht fand, landete unter
          * „Sonstiges", und „Wichtig" suchte man dort gar nicht erst. */ nothing}
      <div class="modal-grid modal-grid--2 task-form__prio-cat">
        <div class="form-group">
          <label class="label" for="task-priority">${t('tasks.priorityLabel')}</label>
          <select class="input" id="task-priority" name="priority">
            ${priorityOptions}
          </select>
        </div>
        <div class="form-group">
          <label class="label" for="task-category">${t('tasks.categoryLabel')}</label>
          <select class="input" id="task-category" name="category">
            ${categoryOptions}
          </select>
        </div>
      </div>

      <!-- DIE NOTIZ STEHT NACH DEM, WAS EINE AUFGABE AUSMACHT (Critique
           2026-10-05, R16). Sie stand direkt unter dem Titel, und mit ihrer
           Formatierleiste lag die Faelligkeit mobil bei y=700 von 844 - wann,
           wer und wie wichtig kamen erst nach dem Freitext. Im Hauptteil
           bleibt sie trotzdem: eine Zusammenfassung kann Freitext nicht
           tragen (#731), hinter den Aufklapper gehoert sie nicht. Die Leiste
           erscheint erst mit dem Fokus im Feld (utils/markdown-toolbar.js). -->
      <div class="form-group">
        <label class="label" for="task-description">${t('tasks.descriptionLabel')}</label>
        ${foreign(renderMarkdownToolbar())}
        <textarea class="input input--grows" id="task-description" name="description"
                  rows="3" placeholder="${t('tasks.descriptionPlaceholder')}" .value=${task?.description ?? ''}></textarea>
        <small class="form-hint">${t('tasks.descriptionMarkdownHint')}</small>
      </div>

      ${advancedSectionMarkup(advancedFields, { label: advancedLabel, hint: advancedHint })}

      ${recurrenceTucked ? nothing : html`${foreign(recurrenceHtml)}${routineField}${rotationSection}`}

      ${reminderTucked ? nothing : reminderSection}

      <div id="task-form-error" class="form-error" role="alert" hidden></div>

      <div class="modal-panel__footer modal-panel__footer--plain">
        ${isEdit ? html`
          <button type="button" class="btn btn--danger-outline" data-action="delete-task"
                  data-id="${task!.id}">
            <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
          </button>` : nothing}
        <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
        <button type="submit" class="btn btn--primary" id="task-submit-btn">
          ${isEdit ? t('common.save') : t('common.add')}
        </button>
      </div>
    </form>`;
}

/** Die Felder hinter dem Aufklapper "Mehr Details" (advancedSection in renderModalContent). */
function advancedFieldsSection({
  task, pointsValue, prefillPoints, statusValue, visibility, locked,
  countdownTucked, countdownField, recurrenceTucked, recurrenceHtml, routineField, rotationSection, reminderTucked, reminderSection,
}: {
  task: Task | null; pointsValue: number | string; prefillPoints: number; statusValue: string; visibility: string; locked: boolean;
  countdownTucked: boolean; countdownField: unknown; recurrenceTucked: boolean; recurrenceHtml: string; routineField: unknown; rotationSection: unknown;
  reminderTucked: boolean; reminderSection: unknown;
}) {
  return html`
      <div class="modal-grid modal-grid--2">
        <div class="form-group">
          <label class="label" for="task-start-date">${t('tasks.startDateLabel')}</label>
          <yuvomi-datepicker type="date" id="task-start-date" name="start_date"
                 value="${formatDateInput(task?.start_date)}"></yuvomi-datepicker>
        </div>
        <div class="form-group">
          <label class="label" for="task-points">${t('tasks.pointsLabel')}</label>
          <input class="input" type="number" id="task-points" name="points" inputmode="numeric"
                 min="0" step="1" placeholder="0" ${fieldDefault(String(pointsValue))}>
          <p class="task-field-hint">${prefillPoints
            ? t('tasks.pointsDefaultHint', { count: prefillPoints })
            : t('tasks.pointsHint')}</p>
        </div>
      </div>

      <div class="form-group task-tags-field">
        <label class="label" for="task-tag-input">${t('tasks.tagsLabel')}</label>
        <div class="task-tags-editor" id="task-tags-editor">
          <div class="task-tags-editor__chips" id="task-tags-chips"></div>
          <input class="input task-tags-editor__input" type="text" id="task-tag-input"
                 list="task-tag-suggestions" autocomplete="off"
                 placeholder="${t('tasks.tagsPlaceholder')}">
          <datalist id="task-tag-suggestions">
            ${state.allTags.map((entry) => html`<option value="${entry.tag}"></option>`)}
          </datalist>
        </div>
        <p class="task-field-hint">${t('tasks.tagsHint')}</p>
      </div>

      <!-- DAS FELD STAND BIS #807 NUR IM BEARBEITEN-ZWEIG. Vergessen war es
           nicht, aber die Annahme darunter stimmte nicht: notiert wird oft
           etwas, das laengst laeuft, und dafuer brauchte es bisher zwei
           Schritte - anlegen, wieder oeffnen, umstellen. Die Vorauswahl bleibt
           der erste Status, damit ein Anlegen, das das Feld nicht beruehrt,
           sich genau wie vorher verhaelt. -->
      <div class="form-group">
        <label class="label" for="task-status">${t('tasks.statusLabel')}</label>
        <select class="input" id="task-status" name="status">
          ${STATUSES().map((s) =>
            html`<option value="${s.value}" ?selected=${statusValue === s.value}>${s.label}</option>`
          )}
        </select>
      </div>
${syncTargetField(task)}
      <!-- EINE QUELLE, NICHT ZWEI: die Bedingung war "users.length > 1" und
           beantwortete dieselbe Frage wie der Solo-Schalter, nur aus einer
           anderen Zahl - der geladenen Nutzerliste dieses Moduls statt der
           gezaehlten Haushaltsgroesse. Zwei Quellen fuer eine Frage laufen
           auseinander, sobald eine von beiden einen Sonderfall bekommt
           (Split-Gaeste zaehlen in der Nutzerliste mit, im Haushalt nicht).

           UND VERBORGEN, NICHT ENTFERNT - das ist hier kein Stilfrage, sondern
           die Regel selbst. Der Absende-Pfad liest
           "#task-visibility?.value || 'all'" (unten): ohne den Knoten schreibt
           JEDES Speichern im Solo-Haushalt "all" ueber den gespeicherten Wert,
           und eine als "private" angelegte Aufgabe verliert ihre Sichtbarkeit
           stillschweigend. Der Fehler steckte schon in der alten
           users.length-Bedingung; die Solo-Regel sagt ausdruecklich, dass sie
           keine Daten aendert (utils/household.js), also muss der Knoten
           stehenbleiben. Dokumente machen es an ihrer Stelle genauso. -->
      <div class="form-group" ?hidden=${hidesPrivacyControls('tasks')}>
        <label class="label" for="task-visibility">${t('common.visibility.label')}</label>
        <select class="input" id="task-visibility" name="visibility">
          <option value="all"       ?selected=${visibility === 'all'}>${t('common.visibility.all')}</option>
          <option value="assignees" ?selected=${visibility === 'assignees'}>${t('common.visibility.assignees')}</option>
          <option value="private"   ?selected=${visibility === 'private'}>${t('common.visibility.private')}</option>
        </select>
        <p class="task-field-hint">${t('common.visibility.hint')}</p>
        <p class="task-field-hint field-hint--warn" id="task-visibility-warning" role="status" hidden><i data-lucide="alert-triangle" aria-hidden="true"></i><span>${t('common.visibility.assigneesNobodyHint')}</span></p>
        <p class="task-field-hint field-hint--warn" id="task-visibility-private-warning" role="status" hidden><i data-lucide="alert-triangle" aria-hidden="true"></i><span>${t('common.visibility.privateAssignedHint')}</span></p>
      </div>

      <!-- #830: Die Sperre steht neben der Sichtbarkeit, weil beide dieselbe
           Frage beantworten - wer darf hier was. Sichtbarkeit regelt das Sehen,
           die Sperre das Aendern. In einem Ein-Personen-Haushalt sagen beide
           nichts, also verschwinden sie zusammen (isSoloHousehold). -->
      <div class="form-group" ?hidden=${hidesPrivacyControls('tasks')}>
        ${foreign(formSwitchRowHtml({
          label: t('tasks.lockedToggle'), checked: locked,
          hint: t('tasks.lockedHint'), hintId: 'task-locked-hint', attrs: { id: 'task-locked', name: 'locked' },
        }))}
      </div>

      ${renderDocumentAttachField({
        attachments: (task?.documents ?? []).map((doc: any) => ({ document_id: doc.id, name: doc.name, mime_type: doc.mime_type })),
        label: t('tasks.documentsLabel'),
      })}
${countdownTucked ? html`<div class="task-form__tucked">${countdownField}</div>` : nothing}
${recurrenceTucked ? html`<div class="task-form__tucked">${foreign(recurrenceHtml)}${routineField}${rotationSection}</div>` : nothing}
${reminderTucked ? html`<div class="task-form__tucked">${reminderSection}</div>` : nothing}`;
}
