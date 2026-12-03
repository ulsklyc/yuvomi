/**
 * Modul: Housekeeping
 * Zweck: Dashboard, chore management, reports, and housekeeping staff
 * Abhängigkeiten: /api.js, /i18n.js, /utils/html.js
 */

import { api, auth } from '/api.js';
import { t, formatDayMonth, formatTime, getLocale, getNumberFormat } from '/i18n.js';
import { dateText, timeSpanText } from '/utils/date-format.js';
import { birthDateText, birthDateControlHtml, wireBirthDateField } from '/utils/birth-date.js';
import { esc, REQUIRED_MARK } from '/utils/html.js';
import { periodStepperHtml, syncPeriodReset, swapPeriod, periodArrowKeys, wirePeriodArrowKeys } from '/utils/period-stepper.js';
import { metricGlanceHtml } from '/utils/metric-glance.js';
import { initials } from '/utils/initials.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { emptyStateHTML, mountLoadError } from '/utils/empty-state.js';
import { openModal, closeModal, captureModalContext, confirmOverModal, refocusAfterRender, reportFieldErrors, constraintErrors, advancedSection, dialogInitialFocus } from '/components/modal.js';
import { createPageFab, setPageFabAction } from '/utils/fab.js';
import { wireTablist } from '/utils/tablist.js';
import { attachSegmentIndicator } from '/utils/segment-indicator.js';
import { wireScrollFade, vibrate, acknowledgeCheck, scheduleUndoableDelete, offerUndo } from '/utils/ux.js';
import { swapContent } from '/utils/content-swap.js';
import { redrawList, collapseRow } from '/utils/list-motion.js';
import { wireSwipeRows, maybeShowSwipeHint } from '/utils/swipe-row.js';
import { parseAmountInput, amountToInput } from '/utils/money.js';
import { amountInputAttrs, amountFieldError } from '/utils/amount-field.js';
import { maxUploadBytes, maxUploadMb } from '/utils/upload-limit.js';
import { holdDocumentAttachStyle } from '/components/document-attach.js';
import { isNavModuleReadOnly, canSeeHousekeepingAmounts } from '/permissions.js';
import { pathAccess, mayWritePath } from '/utils/module-access.js';
import { todayKey } from '/shared/date.js';
import { displayTimeZone, zonedDateKey } from '/shared/timezone.js';
import { USER_COLOR_DEFAULT } from '/utils/color.js';
import { colorPickerHtml, wireColorPicker } from '/utils/color-picker.js';
import { intervalSentenceHtml } from '/utils/interval-sentence.js';
import { renderPageColumns } from '/utils/page-layout.js';
import { rowMenuHtml } from '/utils/row-action.js';
import { installPopoverMenus } from '/utils/popover-menu.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { errorSentence, loadErrorSentence, isGone, isAlreadyDeleted } from '/utils/friendly-error.js';



// "2026-07" ist ein API-Schlüssel, kein Anzeigetext: Leser bekommen den
// lokalisierten Monatsnamen (Audit A2-23).
function formatMonthLabel(ym, opts = { month: 'long', year: 'numeric' }) {
  if (!/^\d{4}-\d{2}$/.test(String(ym || ''))) return String(ym || '');
  return new Intl.DateTimeFormat(getLocale(), opts).format(new Date(`${ym}-01T00:00:00`));
}

/**
 * Die Zone, in der diese Seite "heute" liest: die des Haushalts, ohne
 * Einstellung die des Browsers - dieselbe, aus der `todayKey()` den Tag nimmt.
 * Der Server rechnet darin den Tag und seine Grenzen; ist eine Haushaltszone
 * eingestellt, nimmt er ohnehin seine (#1556). Tag und Offset des Geraets
 * gingen hier vorher mit und legten den Check-in auf Reisen auf den Tag des
 * Geraets.
 */
function dayTimeZone() {
  return displayTimeZone() || Intl.DateTimeFormat().resolvedOptions().timeZone || '';
}

function localDayParams() {
  return new URLSearchParams({ timezone: dayTimeZone() });
}


let state = {
  tab: 'dashboard',
  dashboard: null,
  tasks: [],
  reports: [],
  visitReport: null,
  // Monat des Berichte-Tabs (#1137); null folgt dem laufenden Monat.
  reportMonth: null,
  currentMonth: null,
  recentVisits: [],
  templates: [],
  worker: null,
  workers: [],
  workerAvatar: undefined,
  selectedStaffId: null,
  staffLogMonth: todayKey().slice(0, 7),
  staffVisits: [],
  currency: 'EUR',
  // Vom Server (`can_manage` an GET /workers): darf dieser Nutzer Profile
  // anlegen und bearbeiten? Siehe `mayManageWorkers()`.
  canManageWorkers: false,
};

// --------------------------------------------------------
// Nur-lesen (#467, #1265 P6)
// --------------------------------------------------------

/**
 * Darf dieser Nutzer in der Haushaltshilfe schreiben?
 *
 * Die VERBINDLICHE Sperre liegt am Server: das Gate an /api/v1 beantwortet
 * jedes POST/PUT/PATCH/DELETE unter /housekeeping mit 403, sobald das Modul auf
 * `read` steht. Dies ist die ehrliche UI-Entsprechung. Ohne sie trug die Seite
 * bei `read` fast jeden Schreibweg voll bedienbar - ein- und auschecken,
 * Aufgaben aus einer Vorlage oder dem Formular anlegen, abhaken, zuruecknehmen,
 * bearbeiten und loeschen, ein Profil aus dem Leerzustand anlegen -, und jeder
 * endete am 403. Die Besuchszeilen waren schon ehrlich: dort bietet der Server
 * je Besuch an (`can_edit`, `can_delete`, `can_mark_paid`, #1135/#1136) und
 * rechnet das Modulrecht mit ein (`mayWriteHousekeeping()` in
 * server/routes/housekeeping/). Die Seite fragt dort trotzdem selbst, weil
 * ein Rechtewechsel ohne Neuladen ankommt und die Felder so alt sind wie die
 * letzte Antwort.
 *
 * `housekeeping` ist ein echter Rechte-Schluessel (server/permissions.js,
 * `NAV_TO_MODULE` in /permissions.js); `!mayWritePath('/housekeeping')` ist
 * dasselbe Urteil. Als Funktion und nicht als Konstante, damit jedes Neuzeichnen
 * neu fragt. Vorbild: `waste.js`, `health.js`.
 *
 * DREI LINIEN, weil diese Seite ihre Knoepfe einzeln verdrahtet:
 *   1. das Markup nimmt die Affordanz,
 *   2. `readOnlyLatch()` nimmt dem uebrig gebliebenen Knoten die Wirkung
 *      (Positivliste `READ_SAFE_CONTROLS`),
 *   3. die schreibende Verdrahtung haengt gar nicht erst, und jeder Einstieg
 *      (Dialog, Buchung, Check-in, Anlegen) fragt selbst noch einmal - auch
 *      beim Absenden eines Dialogs, der vor einem Rechtewechsel aufging.
 *
 * KEIN WANDTABLETT, KEIN PERSONAL. Ein Display fuehrt `housekeeping` nicht in
 * seiner Scope-Liste (server/display-scopes.js), bekommt das Modul deshalb als
 * `none` und erreicht diese Seite gar nicht; `DISPLAY_WRITE_ROUTES` nennt keine
 * Route hierher. Ein Konto der Haushaltshilfe selbst meldet sich auf keinem Weg
 * an (`canSignIn` in server/auth.js, #243). Ein `actingAsDisplay()` vor der
 * Modulregel braucht es hier also nicht.
 */
function readOnly() {
  return isNavModuleReadOnly('housekeeping');
}

/**
 * Darf dieser Nutzer ein Profil anlegen oder bearbeiten?
 *
 * Eine ZWEITE Grenze neben dem Modulrecht: `POST /housekeeping/worker` prueft
 * `requireAdmin` (server/routes/housekeeping/workers.ts), denn das Profil traegt das
 * Arbeitsverhaeltnis - Satz, Zahlungsrhythmus, Anmeldename. Ein Mitglied mit
 * Schreibrecht am Modul checkt ein und aus und pflegt offene Besuche, aber kein
 * Profil. Vorher fragte die Seite nur `readOnly()`: das Mitglied sah
 * "Profil anlegen" und den Bearbeiten-Stift, und jeder Weg endete am 403
 * (gefunden bei #1976). Ohne das Recht fuehrt die Personenzeile in die
 * Leseansicht, wie bei `read`.
 *
 * Die Rolle entscheidet der Server (`can_manage`), die Seite baut sie nicht
 * nach - wie `can_mark_unpaid` an den Besuchen. `readOnly()` fragt sie
 * trotzdem selbst, weil ein Rechtewechsel ohne Neuladen ankommt.
 */
function mayManageWorkers() {
  return !readOnly() && state.canManageWorkers;
}

/**
 * Die Bedienelemente dieser Seite, die NICHT schreiben. Alles andere sperrt
 * `readOnlyLatch()` bei `read`.
 *
 * Eine POSITIVLISTE wie `READ_SAFE_ACTIONS` in waste.js und health.js, nur aus
 * Selektoren statt Aktionsnamen: diese Seite hat keinen `data-action`-Verteiler,
 * jeder Knopf traegt seinen eigenen Haken. Eine Liste der schreibenden Haken
 * saehe zu jedem morgen ergaenzten Knopf Ja; so ist er gesperrt, bis ihn jemand
 * hier als lesend eintraegt.
 *
 * Tab wechseln, einen Einsatzbericht oeffnen (Uebersicht, Protokoll, Berichte),
 * das Profil einer Person lesen, eine Person fuer ihr Protokoll waehlen, den
 * Monat des Berichts oder des Protokolls wechseln. Verglichen wird das Bedienelement SELBST (`matches`),
 * nicht ein Vorfahr: die Personenzeile ist lesend, ihr Bearbeiten-Knopf nicht.
 */
const READ_SAFE_CONTROLS = [
  '.housekeeping-tab',
  '[data-open-visit]',
  '[data-open-worker]',
  '.housekeeping-staff-row__select',
  '#housekeeping-report-prev',
  '#housekeeping-report-next',
  '#housekeeping-report-current',
  '#housekeeping-staff-month',
].join(', ');

// Was als Bedienelement zaehlt. Ein `label` nicht: sein Klick kommt als eigener
// Klick am Feld an und wird dort beurteilt - sonst sperrte die Beschriftung des
// Monatsfilters den Filter.
const LATCHED_CONTROLS = 'button, input, select, textarea, form, [role="button"]';

/**
 * Der eine Riegel fuer alle Bedienelemente der Seite, in der ERFASSUNGSPHASE an
 * `.housekeeping-page` (Klick und Absenden, siehe `renderShell()`).
 *
 * WARUM CAPTURE: die Listener haengen an den Knoepfen selbst, nicht an einem
 * gemeinsamen Verteiler - ein Riegel in der Blasenphase kaeme zu spaet, der
 * Dialog stuende dann schon (dieselbe Begruendung wie in health.js). Die Dialoge
 * selbst liegen ausserhalb der Seite; sie fragen in ihrem Einstieg und beim
 * Absenden.
 */
function readOnlyLatch(event) {
  if (!readOnly()) return;
  const target = event.target;
  if (typeof target?.closest !== 'function') return;
  const control = target.closest(LATCHED_CONTROLS);
  if (!control || control.matches(READ_SAFE_CONTROLS)) return;
  event.preventDefault();
  event.stopPropagation();
}

/**
 * Sieht dieser Nutzer Loehne, Zahlungen und Betraege (R20)? Ohne das Recht
 * schickt der Server die Felder als `null` (server/routes/housekeeping/,
 * `housekeeping_view_amounts`). Die Seite fragt BEIDES: das Recht aus
 * /auth/me und die Antwort selbst - eine `null` darf nie als „0,00 €" stehen.
 */
function amountsHidden(value) {
  return !canSeeHousekeepingAmounts() || value === null;
}

/** Von-bis eines Besuchs - die Auskunft, die ohne Betraege bleibt. */
function visitTimeText(visit) {
  if (!visit?.check_in) return '';
  // "08:30 - 15:53" wie jede Spanne der App (R23, D11), nicht "08:30-15:53".
  return timeSpanText(visit.check_in, visit.check_out, { suffix: false });
}

function money(value) {
  return getNumberFormat({ style: 'currency', currency: state.currency }).format(Number(value || 0));
}

/**
 * Der Betrag ueber einer Diagrammsaeule: immer ganz, kaufmaennisch gerundet
 * (R20, Re-Critique 2026-10-17 a5 P2-5; seit der Folge zu #2772 auch fuer
 * krumme Summen). "380,00 €" lief bei 390px in seiner Spalte ueber die Kante;
 * nach #2772 misst eine Spalte bei 320px Fenster nur 34px, und "1.234,50 €"
 * (59px) stand selbst bei 390px ueber der Nachbarin. Die Beschriftung ist
 * eine Ablesehilfe fuer die Saeule, nicht die Buchung: der genaue Betrag
 * steht im Namen der Spalte und im Titel der Spur (beide aus money()), in
 * "Offene Zahlungen", in den Besuchen und im Bericht.
 */
function chartMoney(value) {
  return getNumberFormat({
    style: 'currency', currency: state.currency, minimumFractionDigits: 0, maximumFractionDigits: 0,
  }).format(Number(value || 0));
}

function urgencyLabel(status) {
  if (status === 'overdue') return t('housekeeping.overdue');
  if (status === 'today') return t('housekeeping.dueToday');
  return t('housekeeping.ok');
}

function scheduleLabel(value) {
  const map = {
    daily: t('housekeeping.scheduleDaily'),
    twice_monthly: t('housekeeping.scheduleTwiceMonthly'),
    monthly: t('housekeeping.scheduleMonthly'),
  };
  return map[value] || map.monthly;
}

function templateLabel(template, field) {
  if (!template?.key) return template?.[field] || '';
  const key = `housekeeping.taskTemplateData.${template.key}.${field}`;
  const translated = t(key);
  return translated === key ? template[field] : translated;
}

function visitTextPayload(worker, dateValue, dailyRate, extras) {
  const visitDate = dateValue || todayKey();
  const total = Number(dailyRate || 0) + Number(extras || 0);
  const name = worker?.display_name || t('housekeeping.unnamedWorker');
  return {
    event_title: t('housekeeping.calendarVisitTitle', { name }),
    payment_title: t('housekeeping.paymentTaskTitle', { name }),
    payment_description: t('housekeeping.paymentTaskDescription', {
      date: dateText(visitDate),
      amount: money(total),
    }),
  };
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(t('documents.fileReadError')));
    reader.readAsDataURL(file);
  });
}

async function loadStaffVisits(workerId = state.selectedStaffId, monthValue = state.staffLogMonth) {
  if (!workerId) {
    state.staffVisits = [];
    return;
  }
  const res = await api.get(`/housekeeping/visits?month=${encodeURIComponent(monthValue)}&worker_id=${encodeURIComponent(workerId)}`);
  state.staffVisits = res.data?.visits || [];
}

/* NUR DIE JUENGSTE ANTWORT SCHREIBT DEN SEITENZUSTAND (Review zu #1475).
 * Jede Aktion laedt ueber loadData() nach, und zwei davon koennen sich
 * ueberholen: Erledigen laedt nach der Quittung nach, und tippt jemand
 * derweil auf „Rueckgaengig", startet dessen Neuladen spaeter, kommt aber
 * womoeglich frueher an. Die aeltere Antwort traegt dann den erledigten
 * Stand und schrieb ihn ueber den zurueckgenommenen. Wie beim Bericht (#1174)
 * entscheidet der START des Abrufs: sobald ein spaeteres Neuladen gestartet
 * ist, ist jede fruehere Antwort ueberholt - nicht erst, wenn das spaetere
 * ankommt. Sonst gewann die aeltere, wenn das juengere scheiterte, und zeigte
 * den erledigten Stand ueber dem erfolgreich zurueckgenommenen (Codex an
 * #1476). */
let loadDataSeq = 0;

async function loadData() {
  const loadSeq = ++loadDataSeq;
  const dayParams = localDayParams();
  // Waehrend dieses Neuladens kann jemand schon den naechsten Monat gewaehlt
  // haben (#1137): kommt dessen Bericht zuerst an, darf die Antwort hier ihn
  // nicht mit dem alten Monat ueberschreiben. Scheitert der Schritt dagegen,
  // bleibt dieses Neuladen der neueste Stand und gilt (#1174).
  const reportSeq = ++reportFetchSeq;
  const reportMonth = state.reportMonth;
  const [dashboard, tasks, current, report, templates, workers, prefs] = await Promise.all([
    api.get(`/housekeeping/dashboard?${dayParams.toString()}`),
    api.get('/housekeeping/decay-tasks'),
    api.get('/housekeeping/visits'),
    // Der Berichte-Tab behaelt seinen Monat ueber jedes Neuladen (#1137). Jede
    // Aktion der Seite laedt hierueber nach; stuende der Monat nur im
    // Bedienelement, spraenge der Bericht nach dem ersten Bezahlen zurueck.
    reportMonth ? api.get(reportVisitsPath(reportMonth)) : null,
    api.get('/housekeeping/task-templates'),
    api.get(`/housekeeping/workers?${dayParams.toString()}`),
    api.get('/preferences'),
  ]);
  if (loadSeq !== loadDataSeq) return;
  state.dashboard = dashboard.data;
  state.tasks = (tasks.data || []).filter((it) => !pendingTaskDeletes.has(String(it.id)));
  const currentReport = current.data || { visits: [], totals: {} };
  state.currentMonth = currentReport.month || todayKey().slice(0, 7);
  // Die Uebersicht zeigt die juengsten Besuche, egal welchen Monat der
  // Berichte-Tab gerade offen hat.
  state.recentVisits = currentReport.visits || [];
  if (reportSeq > appliedReportSeq) {
    applyVisitReport(report ? report.data : currentReport);
    appliedReportSeq = reportSeq;
    // Der Stepper rechnet vom angezeigten Monat aus. Ist ein Schritt inzwischen
    // gescheitert, hat er den Monat auf den damals angezeigten zurueckgestellt,
    // und dieser Bericht zeigt womoeglich einen anderen (#1174). Laeuft dagegen
    // ein spaeter gestarteter Schritt noch, gehoert der Monat ihm: er wendet
    // seinen Bericht an oder stellt beim Scheitern auf diesen hier zurueck.
    if (!(reportStepInFlight > reportSeq)) state.reportMonth = reportMonth;
  }
  state.templates = templates.data || [];
  state.workers = workers.data || [];
  state.canManageWorkers = workers.can_manage === true;
  state.worker = state.workers[0] || null;
  state.currency = prefs.data?.currency ?? 'EUR';
}

// TEXT-REITER OHNE ICON (D3, Critique 2026-10-16): vier Bereiche sind Text-
// Reiter wie ueberall; mit Zeichen davor lief "Haushaltshilfen" bei 390px
// aus der Leiste.
function renderTabButton(tab, label) {
  const on = state.tab === tab;
  return `
    <button class="housekeeping-tab sub-tab${on ? ' sub-tab--active' : ''}" type="button" role="tab"
            data-tab-id="${esc(tab)}" aria-controls="housekeeping-content"
            aria-selected="${on ? 'true' : 'false'}"${on ? ' aria-current="page"' : ''} tabindex="${on ? '0' : '-1'}">
      <span class="sub-tab__label">${esc(label)}</span>
    </button>
  `;
}

// Kontext-FAB: folgt dem aktiven Tab. „Aufgaben" legt eine Aufgabe an (Dialog
// mit Vorlagen und Formular), „Personal" eine Person; „Übersicht"/„Berichte"
// haben keine Erstellen-Aktion → FAB dort ausgeblendet.
//
// DAS NOMEN FUER DEN DESKTOP-KOPF STEHT SCHON BEIM ANLEGEN AM KNOPF. Der
// Router dockt ihn genau einmal an (dockFabIntoToolbar, nach dem Rendern) und
// nur, wenn `data-dock-label` da ist - ein Tab ohne Aktion, der beim ersten
// Bild offen ist, darf es deshalb nicht loeschen, sonst schwebte der Knopf am
// Desktop fuer den Rest des Besuchs.
let fab = null;

function updateHousekeepingFab() {
  if (!fab) return;
  // Bei `read` blendet layout.css den FAB schon aus; hier faellt auch seine
  // Aktion weg - ausgeblendet ist nicht unerreichbar.
  const content = () => document.querySelector('#housekeeping-content');
  if (state.tab === 'tasks' && !readOnly()) {
    setPageFabAction(fab, {
      label: t('housekeeping.addTask'),
      dockLabel: t('newLabel.tasks'),
      onClick: () => openTaskCreateModal(content()),
    });
  } else if (state.tab === 'staff' && mayManageWorkers()) {
    setPageFabAction(fab, {
      label: t('housekeeping.addWorker'),
      dockLabel: t('newLabel.housekeepingWorker'),
      onClick: () => openStaffModal(null, content()),
    });
  } else {
    // BEWUSST OHNE FAB auf „Uebersicht" und „Berichte" (Critique 2026-10-16,
    // D5 geprueft): dort gibt es nichts anzulegen. Ein Besuch entsteht nur
    // ueber Ein- und Auschecken - ein Zustandswechsel an der Karte der
    // Haushaltshilfe, kein Anlegen -, und die Berichte lesen. Ein FAB, der dort
    // „Aufgabe" anlegte, waere ein Weg in einen anderen Reiter; einer, der
    // eincheckte, ein zweiter Weg neben dem Knopf an der Karte.
    setPageFabAction(fab, { hidden: true, dockLabel: fab.dataset?.dockLabel || t('newLabel.tasks') });
  }
}

function renderShell(container) {
  container.replaceChildren();
  // Kopf nach der Kopfregel (DESIGN.md): Zeile 1 Titel, Zeile 2 die Reiter -
  // auf jedem Reiter derselbe Kopf.
  //
  // DER ZEITRAUM DES BERICHTE-REITERS STEHT UNTER DEN REITERN (Critique R17),
  // als eigene Zeile zwischen Kopf und Inhalt (#housekeeping-period). Bis
  // dahin stand er im Center-Slot des Kopfs: mobil schob er sich als Zeile
  // ZWISCHEN Titel und Reiter, und die Leiste sprang beim Wechsel auf
  // "Berichte" von y=53 auf y=105 unter dem Finger weg (Kopf 118 -> 170px).
  // Im Kopf UNTER die Leiste ruecken geht nicht: die Shell dockt den Kopf an
  // seiner letzten Zeile an (der Andock-Helfer in utils/ux.js), dann wanderten
  // die Reiter aus dem Bild und der Stepper bliebe stehen. Dieselbe Stelle wie
  // im Schichtplan/Vergleich: der Zeitraum gehoert dem Reiter, also steht er
  // an dessen Anfang. Der Slot liegt AUSSERHALB von #housekeeping-content,
  // weil der Inhalt bei jedem Monatsschritt neu gebaut wird und der Pfeil,
  // auf dem jemand blaettert, seinen Fokus behalten muss; auf den anderen
  // Reitern ist er leer und verborgen (syncReportPeriod()).
  //
  // AM DESKTOP STEHT ER WIEDER IN DER TITELZEILE (Entscheidung R17, E16). Dort
  // sprang nie etwas - Titel, Zeitraum und Kopf-Pille teilen sich Zeile 1 -,
  // und unter den Reitern scrollte der Monat mit dem Inhalt weg. Ein Knoten,
  // zwei Plaetze: placeReportPeriod() haengt den Slot ab 1024px (ab dort dockt
  // auch die Kopf-Pille an) als Center-Slot in den Kopf und darunter zurueck
  // zwischen Kopf und Inhalt. Das Markup traegt den schmalen Platz, damit eine
  // Seite ohne `matchMedia` die Reiter nie verschiebt.
  // Breitenregel (DESIGN.md, R16 2026-10-05): Flaeche mit Spalten. Die Seite
  // fuehrt das breite Mass, der Kopf endet in allen vier Reitern an derselben
  // Kante (vorher 996 in der Uebersicht, 720 in den anderen - der Knopf
  // sprang mit). Die Listenreiter stehen im Spaltenraster (`.page-columns`):
  // Liste auf dem Lesemass, daneben Kennzahlen bzw. das Protokoll.
  container.insertAdjacentHTML('beforeend', `
    <section class="housekeeping-page app-page app-page--dashboard app-page--columns" data-composition="dashboard" aria-labelledby="housekeeping-title">
      <header class="page-toolbar page-toolbar--narrow page-toolbar--tabs-title housekeeping-toolbar">
        <h1 class="page-toolbar__title" id="housekeeping-title">${esc(t('housekeeping.title'))}</h1>
        <div class="page-toolbar__actions"></div>
        <nav class="housekeeping-tabs page-toolbar__bar" role="tablist" aria-label="${esc(t('housekeeping.bottomNav'))}">
          ${/* R20: die Reiter heissen nach ihrem Inhalt, nicht wie die Kapsel-
                Tabs "Uebersicht" und "Aufgaben" darunter (Re-Critique a5). */ ''}
          ${renderTabButton('dashboard', t('housekeeping.tabVisits'))}
          ${renderTabButton('tasks', t('housekeeping.tabChores'))}
          ${renderTabButton('reports', t('housekeeping.reports'))}
          ${renderTabButton('staff', t('housekeeping.staffTitle'))}
        </nav>
      </header>
      <div class="housekeeping-period" id="housekeeping-period" hidden></div>
      <div class="housekeeping-content" id="housekeeping-content"></div>
    </section>
  `);

  fab = createPageFab({ id: 'housekeeping-fab', dockLabel: t('newLabel.tasks') });
  const page = container.querySelector('.housekeeping-page');
  page.appendChild(fab);
  // Der Riegel fuer jeden Knopf der Seite (siehe readOnlyLatch()). Er haengt an
  // der Seite, die hier jedes Mal neu entsteht, und damit auch am Kopf mit dem
  // Monats-Stepper des Berichte-Tabs.
  page.addEventListener('click', readOnlyLatch, true);
  page.addEventListener('submit', readOnlyLatch, true);
  watchReportPeriodPlace(page);

  wireTablist(container.querySelector('.housekeeping-tabs'), {
    activeId: state.tab,
    onChange: (id, { direction = 0 } = {}) => { state.tab = id; renderCurrentTab(container, { direction }); },
  });
  // Geteilte gleitende Kapsel (Re-Critique 2026-09-27, D8); `key`, weil die
  // Seite den Kopf bei jedem Aufruf neu baut.
  attachSegmentIndicator(container.querySelector('.housekeeping-tabs'), { key: 'housekeeping-tabs' });
  // Scroll-Affordanz der Bar-Zeile: laeuft die Leiste ueber (schmale Geraete,
  // lange Locales), zeigt der geteilte Peek-Fade (.page-toolbar__bar) den
  // Anschnitt statt Tabs stumm zu verstecken.
  wireScrollFade(container.querySelector('.housekeeping-tabs'));
  renderCurrentTab(container);
}

/* `direction` kommt nur vom Reiterwechsel (wireTablist): dann blendet der neue
 * Reiter in Schrittrichtung ein (utils/content-swap.js). Jeder andere Aufruf -
 * erster Aufbau, Auffrischen nach einer Handlung - tauscht ohne Blende; dort
 * traegt die betroffene Zeile die Bewegung (redrawList/collapseRow). */
function renderCurrentTab(container, { direction = null } = {}) {
  const content = container.querySelector('#housekeeping-content');
  if (!content) return;
  // Der Reiter steht an der Seite (Stil-Haken je Reiter). Das Mass folgt ihm
  // NICHT mehr: die Seite hat eine Kante fuer alle Reiter (housekeeping.css).
  const page = container.querySelector('.housekeeping-page');
  if (page) page.dataset.tab = state.tab;
  swapContent(content, () => {
    content.replaceChildren();
    if (state.tab === 'tasks') renderTasks(content);
    else if (state.tab === 'reports') renderReports(content);
    else if (state.tab === 'staff') renderStaff(content);
    else renderDashboard(content);
  }, { direction: direction ?? 0, animate: direction !== null });
  // Der Zeitraum gehoert nur dem Berichte-Tab; renderReports() setzt ihn selbst.
  if (state.tab !== 'reports') syncReportPeriod(content);
  updateHousekeepingFab();
  if (window.lucide) window.lucide.createIcons({ el: container });
}

/* DER SATZ DER APP, NIE DER DES SERVERS (#1909). Bis dahin zeigte jeder
 * gescheiterte Schreibvorgang hier `err.message` - den englischen Text des
 * Servers ("Visit not found.") oder den des Browsers. Jetzt nennt der Server
 * den Fall (`reason`, server/routes/housekeeping/), und
 * utils/friendly-error.js haelt den Satz dazu; alles andere bekommt den
 * allgemeinen Satz.
 *
 * Ist das Ziel inzwischen weg (eine andere Person hat den Einsatz oder die
 * Aufgabe geloescht, schon ausgecheckt) oder schon eingecheckt, kommt die
 * Seite frisch - sonst stuende der alte Stand weiter da und scheiterte beim
 * naechsten Versuch genauso. Ein offener Dialog bleibt mit seiner Eingabe. */
/** Loeschen, das schon erledigt ist, ist kein Fehler: `reason` nennt, was hier geloescht werden sollte. */
async function deleteUnlessGone(path, reason, options) {
  try {
    await api.delete(path, options);
  } catch (err) {
    if (!isAlreadyDeleted(err, reason)) throw err;
  }
}

async function reportWriteError(err) {
  window.yuvomi?.showToast(errorSentence(err), 'danger');
  if (!isGone(err) && err?.data?.reason !== 'housekeeping_already_checked_in') return;
  try {
    await loadData();
    if (state.selectedStaffId) await loadStaffVisits();
    renderCurrentTab(document.querySelector('.page-transition') || document.body);
  } catch { /* der Toast oben nennt den Fehler */ }
}

/* Ein Ladefehler nach dem ersten Aufbau (Monat wechseln, Person waehlen): der
 * Satz zur Ursache, sonst der Ladesatz der Seite - nie der Text des Servers. */
function reportLoadError(err) {
  window.yuvomi?.showToast(loadErrorSentence(err) ?? t('housekeeping.loadError'), 'danger');
}

async function toggleSession(container, workerId) {
  if (readOnly()) return;
  const worker = state.workers.find((item) => String(item.id) === String(workerId));
  // `current_session` ist die noch offene Sitzung. `today_session` traegt auch
  // eine abgeschlossene und haette hier ein zweites Auschecken ausgeloest.
  const current = worker?.current_session;
  if (!state.workers.length) {
    window.yuvomi?.showToast(t('housekeeping.checkInDisabled'), 'warning');
    return;
  }
  if (!worker) return;
  // DIE QUITTUNG KOMMT MIT DEM TIPP (Critique R24, G0-Shell-P1-2): Ein- und
  // Auschecken stehen fest, sobald getippt ist. Vorher kam der Satz nach dem
  // Roundtrip (gemessen 300-700 ms) und nach einem Modulwechsel im naechsten
  // Modul. Scheitert die Anfrage, ersetzt der Fehler-Toast die Quittung.
  try {
    if (current) {
      const pending = api.post('/housekeeping/work-sessions/check-out', { worker_id: worker.id });
      // "<Person> ausgecheckt." mit Rueckweg (Critique R23, D6): ein Fehlgriff
      // auf "Auschecken" war endgueltig, und der Primaerknopf danach hiess
      // "Einchecken" - der naechste Tipp legte einen zweiten Einsatz an.
      // Rueckgaengig oeffnet dieselbe Sitzung am Server wieder; es wartet
      // auf das Auschecken (`pending`), dessen Antwort die Sitzung nennt.
      offerUndo({
        message: t('housekeeping.checkedOutNamed', { name: worker.display_name }),
        pending,
        undo: async () => {
          const out = await pending;
          const sessionId = out?.data?.id ?? current.id;
          await api.post(`/housekeeping/work-sessions/${sessionId}/reopen`, {});
          await reloadAfterSave(() => loadData());
          renderCurrentTab(container);
        },
        onError: (err) => { reportWriteError(err); },
      });
      await pending;
    } else {
      const pending = api.post('/housekeeping/work-sessions/check-in', {
        worker_id: worker.id,
        daily_rate: worker.rate_type === 'hourly' ? 0 : (worker.daily_rate || 0),
        extras: 0,
        timezone: dayTimeZone(),
        ...visitTextPayload(worker, todayKey(), worker.rate_type === 'hourly' ? 0 : (worker.daily_rate || 0), 0),
      });
      // Dieselbe Form wie das Auschecken (D6, "<Objekt> <Verb>"), vorher
      // "Check-in gespeichert." - ein drittes Wort fuer dieselbe Handlung.
      window.yuvomi?.showToast(t('housekeeping.checkedInNamed', { name: worker.display_name }), 'success');
      await pending;
    }
    await reloadAfterSave(() => loadData());
    // Nur den Tab neu zeichnen, nicht die Schale: ein neuer Kopf verloere den
    // FAB, den der Router einmal nach dem Rendern aus der Seite in die Shell
    // (bzw. am Desktop in den Kopf) gehoben hat - der neu angelegte bliebe im
    // Scrollport liegen, der alte mit veralteter Aktion in der Shell.
    renderCurrentTab(container);
  } catch (err) {
    await reportWriteError(err);
  }
}

/**
 * Der Check-Knopf einer Person bei `housekeeping: read` - die Antwort folgt dem
 * DATENSATZ.
 *
 * Der Knopf traegt zweierlei: die Handlung (ein- oder auschecken) und im
 * eingecheckten Zustand eine Auskunft, die sonst auf dieser Seite nirgends
 * steht. Die Zeile daneben nennt nur die Uhrzeit des Einsatzes und liest dafuer
 * auch eine schon beendete Sitzung von heute (`current_session` gegen
 * `today_session`, #1133) - ob die Person GERADE da ist, sagt allein der Knopf.
 *
 * Eine offene Sitzung bleibt deshalb als ZEICHEN stehen: ein `span role="img"`,
 * dessen Beschriftung den Zustand nennt, kein `disabled`-Knopf, der Treffer-
 * flaeche und Hover behielte und „Auschecken" fuer eine Beruehrung verspraeche,
 * die nichts tut. Ohne offene Sitzung faellt die Stelle ganz weg: „nicht
 * eingecheckt" ist kein Zustand, den ein leerer Knopf zeigen muesste.
 *
 * Der Wortlaut ist der der Uebersichts-Kachel (`dashboard.housekeepingPresent`),
 * die denselben Zustand aus derselben offenen Sitzung liest - ein Zustand, ein
 * Satz, in allen Sprachen schon uebersetzt.
 */
function presenceSignHtml(checkedIn) {
  if (!checkedIn) return '';
  const label = t('dashboard.housekeepingPresent');
  return `
      <span class="housekeeping-check-small housekeeping-check-small--static" role="img" aria-label="${esc(label)}">
        <i data-lucide="log-in" aria-hidden="true"></i>
        <span>${esc(label)}</span>
      </span>`;
}

function renderWorkerSummary() {
  if (!state.workers.length) {
    // Der Leerzustand bot „Profil anlegen" an; ohne das Recht dazu (`read`
    // oder kein Admin) faellt die Aktion weg, und die Auskunft sagt, wer es
    // anlegt, statt zu etwas aufzufordern, das am 403 endet.
    const manage = mayManageWorkers();
    return emptyStateHTML({
      icon: 'user-plus',
      title: t('housekeeping.noWorkerTitle'),
      description: t(manage ? 'housekeeping.noWorkerHint' : 'housekeeping.noWorkerHintAdminOnly'),
      // Primaer, weil die Uebersicht kein FAB hat (updateHousekeepingFab,
      // Kanon D5): hier ist dies der einzige Weg zum Profil.
      action: !manage ? null : {
        label: t('housekeeping.setupProfileAction'),
        icon: 'plus',
        attrs: { id: 'housekeeping-create-profile' },
      },
    });
  }
  const rows = state.workers.map((worker) => {
    // Derselbe Knopf fuehrt beide Richtungen: toggleSession() liest die offene
    // Sitzung und checkt aus, sonst ein. Er trug im eingecheckten Zustand ein
    // disabled-Attribut - und weil er der EINZIGE Ausloeser ist, war der
    // Auscheck-Zweig damit unerreichbar (#1133).
    const checkedIn = !!worker.current_session;
    // Zwei verschiedene Fragen: `checkedIn` traegt den Knopf ("arbeitet
    // gerade"), `session` die Zeile darunter ("war heute da"). Haengt die
    // Zeile am Knopf, verliert sie nach dem Auschecken den Besuch von heute
    // und faellt auf den Tarif zurueck.
    const session = worker.current_session ?? worker.today_session;
    // DER FOLGEZUSTAND (R23, D6): nach dem Auschecken sagte die Zeile dasselbe
    // wie davor ("Einsatz erfasst um 08:00"), und "Einchecken" stand als
    // Primaerknopf da. Jetzt steht der Einsatz als Spanne da, und ein zweites
    // Einchecken am selben Tag ist moeglich (#1138), aber nicht mehr die
    // naheliegende Handlung.
    const doneToday = !checkedIn && Boolean(worker.today_session?.check_out);
    const sessionLine = !session ? null
      : checkedIn ? `${t('housekeeping.checkedInAt')} ${formatTime(session.check_in)}`
        : doneToday ? t('housekeeping.visitToday', { from: formatTime(session.check_in), to: formatTime(session.check_out) })
          : `${t('housekeeping.visitRecordedAt')} ${formatTime(session.check_in)}`;
    return `
    <section class="housekeeping-worker-strip">
      <div class="housekeeping-avatar" style="background:${esc(worker.avatar_color) || 'var(--module-housekeeping)'}">
        ${worker.avatar_data ? `<img src="${esc(worker.avatar_data)}" alt="${esc(worker.display_name)}">` : esc(initials(worker.display_name))}
      </div>
      <div class="housekeeping-worker-strip__identity">
        <strong>${esc(worker.display_name)}</strong>
        <span>${esc(sessionLine ?? (amountsHidden(worker.daily_rate) ? t('housekeeping.notHereToday') : (worker.rate_type === 'hourly' ? `${money(worker.hourly_rate)}/${t('housekeeping.rateHourly')}` : `${money(worker.daily_rate)} · ${scheduleLabel(worker.payment_schedule)}`)))}</span>
      </div>
      ${readOnly() ? presenceSignHtml(checkedIn) : `
      <button class="btn ${checkedIn || doneToday ? 'btn--secondary' : 'btn--primary'} housekeeping-check-small" type="button"
              data-worker-check="${worker.id}">
        <i data-lucide="${checkedIn ? 'log-out' : 'log-in'}" aria-hidden="true"></i>
        <span>${esc(checkedIn ? t('housekeeping.checkOut') : t(doneToday ? 'housekeeping.checkInAgain' : 'housekeeping.checkIn'))}</span>
      </button>`}
    </section>
  `;
  }).join('');
  return `
    <div class="housekeeping-worker-stack">
      ${rows}
    </div>
  `;
}

function renderDashboard(content) {
  content.replaceChildren();
  const data = state.dashboard || {};
  if (!state.workers.length) {
    content.insertAdjacentHTML('beforeend', renderWorkerSummary());
    content.querySelector('#housekeeping-create-profile')?.addEventListener('click', () => {
      openStaffModal(null, content, { afterSave: () => renderDashboard(content) });
    });
    return;
  }
  const maxPayment = Math.max(1, ...(data.monthly_payments || []).map((row) => row.total));
  const bars = (data.monthly_payments || []).map((row) => {
    // ANTEIL, KEINE PIXELHOEHE. Hier stand `style="height:${...}px"` mit einer
    // im JS gerechneten Zahl - ein hartkodierter Designwert im Markup, und der
    // Balken skalierte deshalb nicht mit seiner Karte. Der Wert ist DATEN
    // (0..1), die Geometrie gehoert dem Stylesheet; dieselbe Bauart wie
    // `--span-from/--span-to` am Wetterbalken und `--bar-scale` im Budget.
    // Der Mindestanteil haelt einen kleinen Betrag sichtbar. Ein Monat OHNE
    // Zahlung bleibt leer (R19): seit der Server alle sechs Monate liefert,
    // stuende sonst ueber jeder Null ein Stummel, als waere etwas gezahlt.
    const scale = row.total > 0 ? Math.max(0.06, row.total / maxPayment) : 0;
    // BEZAHLT UNTEN, OFFEN DARUEBER (R20, Re-Critique 2026-10-17 a5 P2-5).
    // Die Saeule ist die Summe der Besuche eines Monats; ihr bezahlter Teil
    // steht voll, der offene als Tint derselben Serie - die Legende darunter
    // nennt beide, und "Offene Zahlungen" im Abschnittskopf findet sich in
    // der Saeule wieder. Vorher war die Saeule eine Kapsel in einer vollen
    // Bahn (las sich als Fortschritt), und ueber jedem leeren Monat stand
    // "0,00 €". Ein Monat ohne Besuch traegt jetzt nur die Grundlinie.
    const paidShare = row.total > 0 ? Math.max(0, Math.min(1, (row.total - (row.pending || 0)) / row.total)) : 0;
    const name = row.total > 0
      ? `${formatMonthLabel(row.month)}: ${money(row.total)}${row.pending > 0 ? ` (${t('housekeeping.paymentPending')} ${money(row.pending)})` : ''}`
      : `${formatMonthLabel(row.month)}: ${money(0)}`;
    // Wert sichtbar am Balken statt nur im Hover-title: das Chart trug sonst
    // keine ablesbare Achse oder Zahl (Audit A2-23).
    return `
      <div class="housekeeping-chart__bar-wrap" role="listitem" aria-label="${esc(name)}">
        <span class="housekeeping-chart__value" aria-hidden="true">${row.total > 0 ? esc(chartMoney(row.total)) : ''}</span>
        <div class="housekeeping-chart__track" title="${esc(name)}" aria-hidden="true">
          ${row.total > 0 ? `<div class="housekeeping-chart__bar" style="--bar-scale:${scale.toFixed(4)};--paid-share:${(paidShare * 100).toFixed(1)}%"></div>` : ''}
        </div>
        <span aria-hidden="true">${esc(formatMonthLabel(row.month, { month: 'short' }))}</span>
      </div>
    `;
  }).join('');

  // EIN DIAGRAMM ERST AB ZWEI MONATEN (Critique R24, G2-Haushaltshilfe-P2-2):
  // mit einem Monat Daten zeigte es fuenf leere Grundlinien und eine Saeule -
  // ein Verlauf ohne Verlauf. Dann sagt ein Satz, was die eine Saeule sagte.
  const paidMonths = (data.monthly_payments || []).filter((row) => row.total > 0);
  const paymentsSentence = paidMonths.length === 1
    ? t(paidMonths[0].pending > 0 ? 'housekeeping.paymentsMonthWithOpen' : 'housekeeping.paymentsMonthAllPaid', {
      month: formatMonthLabel(paidMonths[0].month),
      total: money(paidMonths[0].total),
      pending: money(paidMonths[0].pending || 0),
    })
    : '';
  const recentVisits = (state.recentVisits || []).slice(0, 5);
  // EIN DATUMSFORMAT IM MODUL (R23, D11): die letzten Besuche trugen
  // "23.10.2026", die Berichte "23.10." - jetzt Wochentag und Tag, das Jahr
  // nur ausserhalb des laufenden.
  const recentRows = recentVisits.map((visit) => visitRowHtml(visit, {
    dateText: dateText(visit.check_in, { weekday: true }),
    className: 'housekeeping-staff-log-row',
  })).join('');

  content.insertAdjacentHTML('beforeend', `
    ${renderWorkerSummary()}
    ${/* EINE KENNZAHLZEILE OBEN, IN JEDER BREITE (Critique R24, E2): am
          Desktop standen vier Kacheln (Besuche, Letzter Besuch, Faellig,
          Erledigt) als Reihe ueber den Besuchen, mobil die Kurzzeile mit
          Aufklapper zu denselben Kacheln. Jetzt die statische Kurzzeile wie
          Konten, Darlehen, Abos und die Berichte nebenan. "Letzter Besuch"
          entfaellt: dieselbe Angabe steht in der ersten Zeile der Besuche
          darunter (und beim Check-in in der Karte darueber) - eine Zahl nie
          doppelt auf einer Flaeche (R24 S9-F2). Die Nebenwerte nennen die
          Arbeiten des Monats, nur wenn es welche gibt. */ ''}
    ${metricGlanceHtml({
    label: t('housekeeping.visitsThisMonth'),
    value: String(data.visits_this_month ?? 0),
    everywhere: true,
    flows: [
      (data.pending_tasks ?? 0) > 0 ? { label: t('housekeeping.pendingChores'), amount: String(data.pending_tasks) } : null,
      (data.finished_tasks_this_month ?? 0) > 0 ? { label: t('housekeeping.finishedChores'), amount: String(data.finished_tasks_this_month) } : null,
    ],
  })}
    <!-- DIE LISTE VOR DEM DIAGRAMM (R10 L10, A3 P2-10): mobil begannen die
         letzten Besuche bei y=760 von 844, hinter Personal, Kennzahlen und dem
         252px hohen Zahlungsdiagramm. Die Besuche sind, was man hier nachsieht;
         der Verlauf der Zahlungen ist die Einordnung darunter. -->
    <!-- BESUCHE | ZAHLUNGEN (Re-Critique 2026-09-28, P5): ab 1280px stehen
         beide Karten nebeneinander, und die Uebersicht bekommt das breite Mass
         (housekeeping.css, [data-tab="dashboard"]) - im Lesemass einer
         Textseite blieben bei 1440 rund 470px leer. Darunter bleibt die
         Reihenfolge Liste vor Diagramm. -->
    <!-- ABSCHNITTSTITEL AUF DER BUEHNE (R16 Schritt 2b; DESIGN.md
         "Ueberschrift ueber Inhalt"): der Titel stand IN der Karte, als
         einziges Modul neben dem Budget. Der Abschnitt (.housekeeping-section)
         traegt keine Flaeche, die Karte darunter nur noch den Inhalt. -->
    <div class="housekeeping-dashboard-columns${amountsHidden(data.monthly_payments) ? ' housekeeping-dashboard-columns--single' : ''}">
    <section class="housekeeping-section">
      <div class="housekeeping-section-heading">
        <h2 class="u-section-title">${esc(t('housekeeping.recentVisits'))}</h2>
      </div>
      <div class="housekeeping-card">
      <div class="housekeeping-staff-log-list">
        ${recentRows || `<p class="housekeeping-muted">${esc(t('housekeeping.noVisits'))}</p>`}
      </div>
      ${/* DIE LETZTEN BESUCHE SIND DER ANFANG DES BERICHTS (R21 S9b, Critique
            a2 "Besuche = Berichte"): dieselben Zeilen standen auf beiden
            Reitern, ohne dass einer den anderen nannte. Die Uebersicht zeigt
            die fuenf juengsten und fuehrt, wenn es mehr gibt, mit einer Zeile
            zum vollstaendigen Monatsbericht - wie "Alle anzeigen" bei Apple. */ ''}
      ${(state.recentVisits || []).length > recentVisits.length ? `
      <button type="button" class="housekeeping-visits-more" data-show-reports>
        <span>${esc(t('housekeeping.allVisitsInReport'))}</span>
        <i data-lucide="chevron-right" class="icon-sm" aria-hidden="true"></i>
      </button>` : ''}
      </div>
    </section>
    ${amountsHidden(data.monthly_payments) ? '' : `<section class="housekeeping-section">
      <div class="housekeeping-section-heading">
        <h2 class="u-section-title">${esc(t('housekeeping.payments'))}</h2>
        <span>${esc(t('housekeeping.pendingPayments'))}: ${esc(money(data.pending_payments || 0))}</span>
      </div>
      <div class="housekeeping-card">
      ${paidMonths.length >= 2 ? `
      <div class="housekeeping-chart" role="list" aria-label="${esc(t('housekeeping.monthlyPayments'))}">
        ${bars}
      </div>
      <ul class="housekeeping-chart__legend" aria-hidden="true">
        <li><span class="housekeeping-chart__swatch"></span>${esc(t('housekeeping.paymentPaid'))}</li>
        <li><span class="housekeeping-chart__swatch housekeeping-chart__swatch--pending"></span>${esc(t('housekeeping.paymentPending'))}</li>
      </ul>` : `<p class="housekeeping-payments-sentence${paymentsSentence ? '' : ' housekeeping-muted'}">${esc(paymentsSentence || t('housekeeping.noPaymentData'))}</p>`}
      </div>
    </section>`}
    </div>
  `);
  if (window.lucide) window.lucide.createIcons({ el: content });
  content.querySelector('[data-show-reports]')?.addEventListener('click', () => {
    (content.closest('.housekeeping-page') || document).querySelector('.housekeeping-tab[data-tab-id="reports"]')?.click();
  });
  // `if (!readOnly())` statt `return`: die lesende Verdrahtung (Bericht
  // oeffnen) steht dahinter und muss bleiben - dieselbe Form wie in health.js.
  if (!readOnly()) {
    content.querySelectorAll('[data-worker-check]').forEach((btn) => {
      btn.addEventListener('click', () => toggleSession(document.querySelector('.page-transition') || document.body, btn.dataset.workerCheck));
    });
  }
  wireVisitRows(content, state.recentVisits || [], async () => {
    await loadData();
    if (content.isConnected) renderDashboard(content);
  }, { onEdit: (visit) => openVisitEditModal(visit, content, { onDone: renderDashboard }) });
}

/**
 * Legt eine Aufgabe an. Gibt zurueck, ob es geklappt hat - der Anlegedialog
 * schliesst nur dann; scheitert es, bleibt er mit der Eingabe stehen.
 */
async function createTask(payload, content) {
  if (readOnly()) return false;
  try {
    await api.post('/housekeeping/decay-tasks', payload);
    window.yuvomi?.showToast(t('housekeeping.taskCreatedToast'), 'success');
    await reloadAfterSave(() => loadData());
    if (content?.isConnected && state.tab === 'tasks') renderTasks(content);
    return true;
  } catch (err) {
    await reportWriteError(err);
    return false;
  }
}

/**
 * Eine Aufgabenzeile in der Listengrammatik (list-row.css): Kreis | Titel +
 * Meta | Aktionen. Bei `housekeeping: read` bleibt die AUSKUNFT - Name,
 * Bereich, Rhythmus und die Dringlichkeit (Toenung und Beschriftung) -, und
 * alle Bedienelemente fallen weg: der Kreis links, das Bearbeiten und das
 * Loeschen.
 *
 * DER KREIS IST KEIN ZUSTAND. Anders als der Haken einer Aufgabe
 * (`.task-status-btn--static`) sieht er an jeder Zeile gleich aus - er heisst
 * „jetzt erledigt" und setzt die Frist zurueck, sagt aber nicht, ob etwas
 * erledigt ist. Deshalb ist er ein LEERER Ring: der gefuellte Kreis mit Haken
 * las sich an jeder Zeile wie „schon erledigt" (Critique 2026-09-26, A3). Den
 * Zustand der Zeile traegt die Dringlichkeit, und die bleibt. Ohne Kreis rueckt
 * der Text an die Kante; eine reservierte Spalte gibt es in der Flex-Zeile nicht.
 *
 * „OK" STEHT NICHT IN DER ZEILE. Nur ein faelliger Zustand hat etwas zu sagen
 * (heute, ueberfaellig) - ein Wort an jeder ruhigen Zeile war Rauschen.
 *
 * DIE ZEILE SELBST OEFFNET DAS BEARBEITEN (Re-Critique 2026-09-27, R11 H6), wie
 * die Geburtstagszeile seit R8: mit Schreibrecht ist die Hauptspalte ein Knopf
 * (`.list-row__main--interactive`), ein Tipp auf Name oder Meta oeffnet den
 * Editor. Vorher tat ein Tipp auf die Zeile nichts, und mobil war der Stift
 * das einzige Ziel. Weil ein Knopf nur Phrasing-Inhalt traegt, ist der Name
 * dort ein `span`; bei `housekeeping: read` verspricht die Spalte nichts und
 * bleibt die Ueberschrift.
 *
 * KEINE ZEILENAKTIONEN MEHR (Critique 2026-10-05, R16 P1). Stift und
 * Papierkorb standen als 2 x 48px mit 4px Abstand am Zeilenende: der Stift
 * oeffnete denselben Dialog wie der Zeilenkoerper (zwei Tab-Stopps, eine
 * Wirkung), der Papierkorb lag einen Daumen neben ihm, und der Name bekam
 * mobil 198 von 358px. Jetzt gilt die Zeilenregel aus DESIGN.md: der Tipp
 * oeffnet, Loeschen steht im Dialogfuss (auch der Tastaturweg) und liegt auf
 * Touch auf dem Wisch zum Zeilenende. ignore.md haelt fest, dass sichtbare
 * Zeilenaktionen sichtbar BLEIBEN - und nennt als Hebel die Zahl; die ist
 * hier null.
 *
 * KEIN ZURUECKNEHMEN-KNOPF MEHR IN DER ZEILE. Er setzte `last_completed` auf
 * leer statt auf den Stand davor und nahm dem Titel mobil 48px. Das Erledigen
 * meldet sich jetzt mit einem Toast samt „Rueckgaengig", der den vorherigen
 * Zeitpunkt wiederherstellt (completeTask()).
 */
function taskRowHtml(task) {
  const ro = readOnly();
  const due = task.urgency_status === 'overdue' || task.urgency_status === 'today';
  const meta = `${due ? `<span class="housekeeping-task__status">${esc(urgencyLabel(task.urgency_status))}</span> · ` : ''}${esc(task.area)} · ${esc(t('housekeeping.everyDays', { days: task.frequency_days }))}`;
  return `
    <div class="swipe-row${ro ? ' swipe-row--static' : ''}" data-swipe-id="${esc(task.id)}">
      ${ro ? '' : `
      <div class="swipe-reveal swipe-reveal--done swipe-reveal--leading" aria-hidden="true">
        <i data-lucide="check" class="icon-md"></i>
        <span>${esc(t('tasks.swipeDone'))}</span>
      </div>
      <div class="swipe-reveal swipe-reveal--delete swipe-reveal--trailing" aria-hidden="true">
        <i data-lucide="trash-2" class="icon-md"></i>
        <span>${esc(t('common.delete'))}</span>
      </div>`}
    <article class="list-row housekeeping-task housekeeping-task--${esc(task.urgency_status)}${ro ? ' housekeeping-task--readonly' : ''}">
      ${ro ? '' : `
      <button class="housekeeping-task__check check-ring" type="button" data-complete-task="${esc(task.id)}"
              aria-label="${esc(t('housekeeping.completeTask', { name: task.name }))}">
        <i data-lucide="check" aria-hidden="true"></i>
      </button>`}
      ${ro ? `
      <div class="list-row__main housekeeping-task__body">
        <h2 class="list-row__name">${esc(task.name)}</h2>
        <p class="list-row__meta">${meta}</p>
      </div>` : `
      <button type="button" class="list-row__main list-row__main--interactive housekeeping-task__body" data-edit-task="${esc(task.id)}">
        <span class="list-row__name">${esc(task.name)}</span>
        <span class="list-row__meta">${meta}</span>
      </button>`}
    </article>
    </div>
  `;
}

/**
 * Der Anlegedialog des Aufgaben-Tabs, hinter dem FAB (mobil) bzw. der
 * Kopf-Pille (Desktop).
 *
 * VORHER standen Vorlagen-Karussell und Formular dauerhaft VOR der Liste: mobil
 * lag die erste Aufgabe bei y=758 von 844, also unter dem Falz - Anlegen (selten)
 * verdraengte Abhaken (haeufig) (Critique 2026-09-26, A3 P1-1). Jetzt ist die
 * Liste der Tab, und das Anlegen ein Dialog: oben die Vorlagen als
 * Schnellauswahl - ein Tipp legt die Aufgabe an, wie vorher im Karussell -,
 * darunter das eigene Formular.
 *
 * Beide Wege legen nur an; bei `housekeeping: read` oeffnet der Dialog gar
 * nicht (der FAB ist dann ohnehin weg, und der `n`-Kurzbefehl fragt dasselbe).
 */
/**
 * DER BEREICH IST EINE AUSWAHL MIT FREITEXT (Critique R24, G2-Haushaltshilfe-P3-1).
 * Ein reines Textfeld legte bei jedem Tippfehler einen neuen Bereich an
 * ("Kueche" neben "Kuche"). Die Liste nennt die Bereiche, die es schon gibt -
 * aus den Arbeiten und den Vorlagen, ohne Dubletten in Gross/klein -, und
 * laesst einen neuen trotzdem zu (`<datalist>`: Vorschlag, kein Zwang).
 */
const AREA_LIST_ID = 'housekeeping-area-options';

function knownAreas() {
  const seen = new Map();
  const add = (raw) => {
    const area = String(raw ?? '').trim();
    if (area && !seen.has(area.toLocaleLowerCase())) seen.set(area.toLocaleLowerCase(), area);
  };
  state.tasks.forEach((task) => add(task.area));
  state.templates.forEach((template) => add(templateLabel(template, 'area')));
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

function areaDatalistHtml() {
  return `<datalist id="${AREA_LIST_ID}">${knownAreas().map((area) => `<option value="${esc(area)}"></option>`).join('')}</datalist>`;
}

function openTaskCreateModal(content) {
  if (readOnly()) return;
  // Eine Vorlage, die schon als Aufgabe in der Liste steht, schlaegt nichts
  // mehr vor: in einem eingerichteten Haushalt standen sonst alle acht
  // Vorschlaege da, und das eigene Formular lag unter dem Falz des Dialogs.
  // Der Index bleibt der in `state.templates` - der Klick liest ihn dort.
  const existing = new Set(state.tasks.map((task) => String(task.name || '').trim().toLocaleLowerCase()));
  const templateButtons = state.templates.map((template, index) => (
    existing.has(templateLabel(template, 'name').trim().toLocaleLowerCase()) ? '' : `
          <button class="housekeeping-template" type="button" data-template-index="${index}">
            <span class="housekeeping-template__name">${esc(templateLabel(template, 'name'))}</span>
            <small>${esc(templateLabel(template, 'area'))} · ${esc(t('housekeeping.everyDays', { days: template.frequency_days }))}</small>
            <i data-lucide="plus" class="housekeeping-template__add" aria-hidden="true"></i>
          </button>`)).join('');
  openModal({
    staged: true, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: t('housekeeping.addTask'),
    size: 'md',
    content: `
      <div class="housekeeping-create">
        ${templateButtons ? `
        <section class="housekeeping-create__templates" aria-labelledby="housekeeping-templates-title">
          <h3 class="housekeeping-create__heading" id="housekeeping-templates-title">${esc(t('housekeeping.taskTemplates'))}</h3>
          ${/* SAGEN, WAS EIN TIPP TUT (R24, G2-Haushaltshilfe-P3-1): die Kacheln
                sahen aus wie eine Auswahl fuer das Formular darunter, legten aber
                sofort an. Der Satz und das Plus an jeder Kachel sagen es. */ ''}
          <p class="housekeeping-create__hint" id="housekeeping-templates-hint">${esc(t('housekeeping.taskTemplatesHint'))}</p>
          <div class="housekeeping-template-list" aria-describedby="housekeeping-templates-hint">${templateButtons}
          </div>
        </section>` : ''}
        <form id="housekeeping-task-form" class="housekeeping-task-form" novalidate aria-labelledby="housekeeping-custom-title">
          <h3 class="housekeeping-create__heading" id="housekeeping-custom-title">${esc(t('housekeeping.addCustomTask'))}</h3>
          <label class="housekeeping-field">
            <span>${esc(t('housekeeping.taskName'))}${REQUIRED_MARK}</span>
            <input name="name" required maxlength="200" autocomplete="off" placeholder="${esc(t('housekeeping.taskNamePlaceholder'))}">
          </label>
          <div class="housekeeping-form-grid housekeeping-form-grid--pair">
            <label class="housekeeping-field">
              <span>${esc(t('housekeeping.taskArea'))}${REQUIRED_MARK}</span>
              <input name="area" required maxlength="100" autocomplete="off" list="${AREA_LIST_ID}" placeholder="${esc(t('housekeeping.taskAreaPlaceholder'))}">
              ${areaDatalistHtml()}
            </label>
            <div class="housekeeping-field">
              <span id="housekeeping-create-frequency-label">${esc(t('housekeeping.taskFrequency'))}${REQUIRED_MARK}</span>
              ${intervalSentenceHtml({
                key: 'common.everyNDays', labelledBy: 'housekeeping-create-frequency-label', count: 7,
                countHtml: `<input name="frequency_days" required inputmode="numeric" type="number" min="1" step="1" value="7" aria-label="${esc(t('housekeeping.taskFrequency'))}">`,
              })}
            </div>
          </div>
          <div class="modal-panel__footer">
            <button class="btn btn--secondary" type="button" data-create-cancel>${esc(t('common.cancel'))}</button>
            <button class="btn btn--primary" type="submit">${esc(t('common.add'))}</button>
          </div>
        </form>
      </div>
    `,
    // Die Vorlagen stehen zuerst; der Fokus springt trotzdem nicht ins
    // Namensfeld, sonst ginge mobil die Tastatur ueber die Schnellauswahl auf.
    initialFocus: 'none',
    onSave: (panel) => {
      let busy = false;
      const run = async (payload) => {
        // Doppeltipp auf eine Vorlage legte sie zweimal an.
        if (busy || readOnly()) return;
        busy = true;
        // Geschlossen wird nur dieser Dialog, nicht einer, der waehrend der
        // Anfrage aufgegangen ist (#1997).
        const modalContext = captureModalContext();
        const ok = await createTask(payload, content);
        busy = false;
        if (ok) closeModal({ force: true, context: modalContext });
      };
      panel.querySelectorAll('[data-template-index]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const template = state.templates[Number(btn.dataset.templateIndex)];
          if (!template) return;
          run({
            name: templateLabel(template, 'name'),
            area: templateLabel(template, 'area'),
            frequency_days: template.frequency_days,
          });
        });
      });
      panel.querySelector('[data-create-cancel]')?.addEventListener('click', () => closeModal());
      panel.querySelector('#housekeeping-task-form')?.addEventListener('submit', (event) => {
        event.preventDefault();
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des
        // Markups melden sich am Feld (constraintErrors, components/modal.js).
        if (reportFieldErrors(constraintErrors(event.currentTarget))) return;
        const fields = event.currentTarget.elements;
        const frequencyDays = Number(fields.frequency_days.value);
        if (!fields.name.value.trim() || !fields.area.value.trim() || !Number.isInteger(frequencyDays) || frequencyDays < 1) return;
        run({
          name: fields.name.value.trim(),
          area: fields.area.value.trim(),
          frequency_days: frequencyDays,
        });
      });
    },
  });
}

/**
 * Erledigen mit Rueckweg: der Toast traegt „Rueckgaengig", und das stellt den
 * Zeitpunkt der VORHERIGEN Erledigung wieder her (`last_completed` zurueck auf
 * den alten Wert, bei einer nie erledigten Aufgabe auf leer). Der Server nimmt
 * beide gespeicherten Formen unveraendert an (Instant mit `Z` bleibt Instant,
 * zonenlose Wanduhrzeit bleibt Wanduhrzeit, api/formats.ts `to: 'instant'`).
 */
async function completeTask(task, content, button = null) {
  if (readOnly()) return;
  if (button?.getAttribute('aria-busy') === 'true') return;
  const previous = task.last_completed ?? null;
  // DIESELBE RUECKMELDUNG WIE DAS ABHAKEN EINER AUFGABE (Critique 2026-09-26,
  // A3 P1-4): Haptik und Quittung im Moment des Tipps, nicht erst nach dem
  // Roundtrip - vorher quittierte nur der Toast, ohne Bewegung und ohne
  // Haptik. Der Ring fuellt sich fuer diesen Moment (`--done`); das
  // Neuzeichnen danach setzt ihn zurueck, denn der Kreis ist kein Zustand
  // (taskRowHtml()). Wie in tasks.js laeuft die Quittung NEBEN dem Roundtrip,
  // und erst danach wird neu gezeichnet - sonst ersetzte das Neuzeichnen den
  // Knopf, bevor sie einen Frame bekam (acknowledgeCheck()).
  vibrate(15);
  button?.classList.add('housekeeping-task__check--done');
  button?.setAttribute('aria-busy', 'true');
  const settled = acknowledgeCheck(button, { checked: true });
  // Die Quittung steht mit dem Tipp und nennt die Arbeit (Critique R24,
  // G0-Shell-P1-2 und G2-Quer-P2-2): vorher "Aufgabe erledigt." nach dem
  // Roundtrip. "Rueckgaengig" wartet auf das Erledigen (offerUndo `pending`).
  const pending = api.post(`/housekeeping/decay-tasks/${task.id}/complete`, {});
  offerUndo({
    message: t('housekeeping.taskDoneNamed', { name: task.name }),
    pending,
    undo: () => undoCompleteTask(task.id, previous, content),
  });
  try {
    await pending;
    await settled;
    await reloadAfterSave(() => loadData());
    if (content?.isConnected && state.tab === 'tasks') renderTasks(content);
  } catch (err) {
    button?.classList.remove('housekeeping-task__check--done');
    button?.removeAttribute('aria-busy');
    await reportWriteError(err);
  }
}

async function undoCompleteTask(taskId, previous, content) {
  if (readOnly()) return;
  try {
    await api.patch(`/housekeeping/decay-tasks/${taskId}`, { last_completed: previous });
    window.yuvomi?.showToast(t('housekeeping.taskUndoneToast'), 'success');
    await reloadAfterSave(() => loadData());
    if (content?.isConnected && state.tab === 'tasks') renderTasks(content);
  } catch (err) {
    await reportWriteError(err);
  }
}

/**
 * Der Aufgaben-Tab ist die LISTE, sonst nichts: Anlegen sitzt hinter dem FAB
 * (openTaskCreateModal()). Der Leerzustand bietet denselben Weg an.
 */
const TASK_ROW = '.swipe-row[data-swipe-id]';

/* Die Liste baut ihre Zeilen bei jeder Aenderung neu. redrawList() haelt die
 * Lage davor fest und bewegt danach, was sich geaendert hat: eine erledigte
 * Aufgabe gleitet an ihre neue Stelle (die Frist setzt zurueck, die Zeile
 * bleibt), eine per "Rueckgaengig" zurueckgekehrte zieht auf, der erste Aufbau
 * blendet gestaffelt ein (utils/list-motion.js). */
function renderTasks(content) {
  redrawList(content, () => drawTasks(content), { selector: TASK_ROW, keyAttr: 'data-swipe-id' });
}

function drawTasks(content) {
  content.replaceChildren();
  const taskRows = state.tasks.map(taskRowHtml).join('');
  const empty = emptyStateHTML({
    icon: 'list-checks',
    title: t('housekeeping.noTasks'),
    ...(readOnly() ? {} : { action: { tone: 'secondary', label: t('housekeeping.addTask'), icon: 'plus', attrs: { 'data-create-task': '' } } }),
  });

  // KEINE KENNZAHLSPALTE (Critique R24, E2): "Faellig" und "Erledigt im Monat"
  // standen hier als zwei grosse Karten fuer zwei Ziffern - dieselben wie auf
  // "Besuche". Die Liste sagt selbst, was faellig ist (die ueberfaelligen
  // stehen oben, rot benannt); die Spur bleibt leer, statt Zahlen zu doppeln.
  content.insertAdjacentHTML('beforeend', renderPageColumns({
    main: `
    <section class="housekeeping-task-list row-carrier" aria-label="${esc(t('housekeeping.tasks'))}">
      ${taskRows || empty}
    </section>`,
  }));
  if (window.lucide) window.lucide.createIcons({ el: content });
  // Jede Verdrahtung darunter schreibt - bei `read` haengt keine.
  if (readOnly()) return;

  content.querySelector('[data-create-task]')?.addEventListener('click', () => openTaskCreateModal(content));

  content.querySelectorAll('[data-complete-task]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const task = state.tasks.find((it) => String(it.id) === btn.dataset.completeTask);
      if (task) completeTask(task, content, btn);
    });
  });

  content.querySelectorAll('[data-edit-task]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const task = state.tasks.find((it) => String(it.id) === btn.dataset.editTask);
      if (task) openTaskEditModal(task, content);
    });
  });

  wireTaskSwipe(content);
}

/**
 * Wischbedienung der Aufgabenliste, dieselbe Zuordnung wie im Einkauf
 * (DESIGN.md, Wischbedienung): der Zeilenanfang traegt das Positive -
 * erledigen -, das Zeilenende das Destruktive. Beide federn zurueck: die
 * erledigte Aufgabe BLEIBT in der Liste (sie setzt nur ihre Frist zurueck),
 * und das Loeschen ist fuenf Sekunden lang widerrufbar - eine hinausgeflogene
 * Karte haette in beiden Faellen behauptet, die Zeile sei weg.
 *
 * Bei `housekeeping: read` bleibt die Verdrahtung aus (renderTasks() kehrt
 * vorher um), und die Zeile traegt `.swipe-row--static`, also keinen Chevron.
 * Der Rueckgabewert ist fuer die Messung da (Bauart `wireBirthdaySwipe`).
 */
function wireTaskSwipe(content) {
  const taskOf = (row) => state.tasks.find((it) => String(it.id) === row.dataset.swipeId);
  const optionen = {
    card: '.housekeeping-task',
    leading: {
      reveal: '.swipe-reveal--done',
      run: (row) => {
        const task = taskOf(row);
        if (task) completeTask(task, content, row.querySelector('[data-complete-task]'));
      },
    },
    trailing: {
      reveal: '.swipe-reveal--delete',
      run: (row) => {
        const task = taskOf(row);
        if (task) deleteTask(task, content);
      },
    },
  };
  wireSwipeRows(content, optionen);
  maybeShowSwipeHint(content);
  return optionen;
}

/* Aufgaben, deren Loeschen noch im Rueckgaengig-Fenster steht. Der Server
 * kennt sie bis zum Ablauf weiter, und jede andere Handlung der Seite laedt
 * ueber loadData() nach - ohne diese Liste stuende die gerade geloeschte Zeile
 * nach dem naechsten Abhaken wieder da, obwohl ihr Toast noch laeuft. */
const pendingTaskDeletes = new Set();

/**
 * Loeschen mit Rueckweg statt Rueckfrage (DESIGN.md, „Eine Geste, die loescht,
 * hat einen Rueckweg"): die Tat laesst sich in einem Satz zuruecknehmen, also
 * traegt sie der Undo-Toast. Die Rueckfrage davor begruendete sich damit, dass
 * mit der Aufgabe der Zeitpunkt der letzten Erledigung verloren geht - genau
 * den haelt `scheduleUndoableDelete` jetzt fest: der Server loescht erst nach
 * dem Fenster, „Rueckgaengig" stellt die Zeile samt Verlauf wieder her.
 */
/**
 * Fokus nach dem Loeschen aus dem Bearbeiten-Dialog: die Zeile, die an die
 * Stelle der geloeschten gerueckt ist (die letzte, wenn es die letzte war) -
 * und die Zeile selbst, wenn "Rueckgaengig" sie zurueckgeholt hat.
 *
 * `refocusAfterRender()` allein kennt keinen Nachbarn: es sucht DENSELBEN
 * Knopf wieder, findet ihn nach dem Loeschen nicht und setzt die Seitenwurzel.
 * Es bleibt der Rueckfall fuer die leere Liste.
 *
 * Hat der Nutzer inzwischen selbst etwas fokussiert, gilt seine Wahl. Frei ist
 * der Fokus auf <body> (die Zeile ist weg), auf der Seitenwurzel (der
 * Rueckfall der Modal-Schicht) und IM NOCH SCHLIESSENDEN DIALOG: der geht erst
 * mit dem Ende seiner Ausgangsanimation aus dem Dokument, das Neuzeichnen kann
 * ihn ueberholen. `_doClose()` laesst einen Fokus ausserhalb des Dialogs dann
 * stehen, statt ihn auf den verschwundenen Ausloeser zurueckzusetzen.
 */
function focusTaskRowAfterDelete(content, taskId, index) {
  const active = document.activeElement;
  const free = !active || active === document.body || active.id === 'main-content'
    || Boolean(active.closest?.('.modal-overlay--closing'));
  if (!free) return;
  const edits = [...(content?.querySelectorAll?.('[data-edit-task]') ?? [])];
  const target = edits.find((el) => el.dataset.editTask === String(taskId))
    ?? edits[Math.min(index, edits.length - 1)];
  if (target) target.focus();
  else refocusAfterRender();
}

/**
 * `afterRepaint` laeuft nach JEDEM Neuzeichnen, das dieses Loeschen ausloest
 * (Liste ohne die Zeile; Liste mit ihr, wenn der Toast sie zurueckholt). Die
 * Liste steht erst neu, wenn die Zeile ausgeklappt ist - wer dem Fokus danach
 * ein Ziel geben will, kann das nicht im selben Atemzug wie den Aufruf tun.
 */
function deleteTask(task, content, afterRepaint = null) {
  if (readOnly()) return;
  const repaint = () => {
    if (!(content?.isConnected && state.tab === 'tasks')) return;
    renderTasks(content);
    afterRepaint?.();
  };
  pendingTaskDeletes.add(String(task.id));
  const index = state.tasks.findIndex((it) => String(it.id) === String(task.id));
  state.tasks = state.tasks.filter((it) => String(it.id) !== String(task.id));
  // Die Zeile klappt aus, die Nachbarn ruecken nach - erst dann steht die
  // Liste ohne sie neu. Der Zustand ist schon geaendert: ein Neuzeichnen, das
  // dazwischenkommt, zeigt dasselbe Ergebnis nur ohne die Bewegung.
  const row = [...(content?.querySelectorAll?.(TASK_ROW) ?? [])]
    .find((el) => el.dataset?.swipeId === String(task.id)) ?? null;
  collapseRow(row).then(repaint);
  scheduleUndoableDelete({
    message: t('housekeeping.taskDeletedToast'),
    commit: async ({ keepalive }) => {
      try {
        await deleteUnlessGone(`/housekeeping/decay-tasks/${task.id}`, 'housekeeping_task_not_found', { keepalive });
      } finally {
        pendingTaskDeletes.delete(String(task.id));
      }
    },
    restore: (err) => {
      pendingTaskDeletes.delete(String(task.id));
      if (!state.tasks.some((it) => String(it.id) === String(task.id))) {
        const at = index < 0 ? state.tasks.length : Math.min(index, state.tasks.length);
        state.tasks = [...state.tasks.slice(0, at), task, ...state.tasks.slice(at)];
      }
      repaint();
      if (err) window.yuvomi?.showToast(errorSentence(err), 'danger');
    },
  });
}

/* BEZAHLEN WIRD BESTAETIGT (#1136). Die Buchung hat Folgen, die ein Klick nicht
 * zeigt: sie hakt die verknuepfte Zahlungsaufgabe ab, und ab da ist der Besuch
 * abgerechnet - aendern, loeschen oder zuruecknehmen kann ihn nur noch ein
 * Admin. Alle drei Ausloeser (Berichtsliste, Besuchsbericht, Personal-Protokoll)
 * laufen deshalb durch diese eine Funktion; test-frontend-audit.js haelt, dass
 * es keinen Weg daran vorbei gibt.
 *
 * `confirmOverModal` statt `confirmModal`: aus dem Besuchsbericht heraus
 * gefragt, verdraengte `confirmModal` den Bericht, und Abbrechen liesse ihn
 * verschwunden zurueck. `closeOnConfirm: false` holt ihn auch nach dem Ja
 * zurueck - scheitert die Buchung, steht der Bericht noch da; geschlossen wird
 * erst in `onPaid`. Ohne offenes Modal verhaelt es sich wie `confirmModal`. */
async function payVisit(visit, onPaid) {
  if (readOnly()) return;
  const confirmed = await confirmOverModal(t('housekeeping.markPaidConfirm'), {
    closeOnConfirm: false,
    confirmLabel: t('housekeeping.markPaid'),
    detail: visit.payment_task_id
      ? t('housekeeping.markPaidConfirmDetailTask')
      : t('housekeeping.markPaidConfirmDetail'),
  });
  if (!confirmed) return;
  try {
    await api.post(`/housekeeping/visits/${visit.id}/pay`, {});
    // Der Satz nennt den Besuch (R24, G2-Quer-P2-2), nicht nur "Zahlung".
    window.yuvomi?.showToast(t('housekeeping.visitPaidNamed', { date: dateText(visit.check_in) }), 'success');
    await onPaid();
    refocusAfterRender();
  } catch (err) {
    await reportWriteError(err);
  }
}

/* Der Rueckweg (#1136). Ob er angeboten wird, entscheidet der Server je Besuch
 * (`can_mark_unpaid`); die Route prueft die Rolle beim Schreiben selbst. Dieselbe
 * Form wie `payVisit`, damit der Bericht auch hier einen Fehler ueberlebt. */
async function unpayVisit(visit, onUnpaid) {
  if (readOnly()) return;
  const confirmed = await confirmOverModal(t('housekeeping.markUnpaidConfirm'), {
    closeOnConfirm: false,
    confirmLabel: t('housekeeping.markUnpaid'),
    detail: t('housekeeping.markUnpaidConfirmDetail'),
  });
  if (!confirmed) return;
  try {
    await api.post(`/housekeeping/visits/${visit.id}/unpay`, {});
    window.yuvomi?.showToast(t('housekeeping.visitUnpaidNamed', { date: dateText(visit.check_in) }), 'success');
    await onUnpaid();
    refocusAfterRender();
  } catch (err) {
    await reportWriteError(err);
  }
}

/**
 * DIE EINE BESUCHSZEILE (Re-Critique 2026-09-27, A3 P2-4 / R10 L10; R18/D6
 * seit 2026-10-16).
 *
 * Derselbe Besuch stand in zwei Grammatiken: in der Uebersicht mit dem Datum
 * als Titel, in den Berichten mit Avatar und Namen als Titel. Ein Besuch ist
 * ein Ereignis an einem Tag; das Datum fuehrt, die Person steht im Meta
 * (entfaellt, wo die Liste schon einer Person gehoert: Personal-Protokoll).
 *
 * SEIT D6 AUCH DIESELBEN AKTIONEN. Bis hierher trug die Uebersicht einen Stift
 * (der den Koerper doppelte, der selbst nichts tat), die Berichte Geldschein +
 * Bericht, das Protokoll Geldschein + Stift + Papierkorb - drei Zeilen fuer
 * einen Besuch. Jetzt: der KOERPER oeffnet den Einsatzbericht (die
 * Leseansicht, die jede Person sehen darf und in deren Fuss Bezahlen steht),
 * und EIN Mehr-Knopf traegt Bearbeiten, Bezahlen und Loeschen - jeweils nur,
 * wenn der Server es fuer diesen Besuch zugesteht (`can_edit`, `can_mark_paid`,
 * `can_delete`, #1135). Warum etwas fehlt, steht in der Metazeile.
 *
 * `readOnly()` steht ZUSAETZLICH da (#1265 P6): die Felder sind so alt wie
 * die letzte Antwort, ein Rechtewechsel kommt ohne Neuladen an.
 *
 * @param {object} visit
 * @param {{ dateText: string, visitDate?: string, showWorker?: boolean,
 *           paymentText?: string, className?: string }} opts
 */
function visitRowHtml(visit, { dateText, visitDate = dateText, showWorker = true, paymentText, className = '' } = {}) {
  // Ohne Betragsrecht (R20) nennt die Zeile die Zeit statt Betrag und Zahlstatus.
  const hidden = amountsHidden(visit.total_amount);
  // OFFEN IST EIN ETIKETT, BEZAHLEN DIE HANDLUNG DER ZEILE (Critique R24,
  // G2-Haushaltshilfe-P2-2). "Ausstehend" stand als drittes Wort im
  // Metatext und Bezahlen im Mehr-Menue - der haeufigste Schritt nach einem
  // Besuch lag zwei Tipps tief. Jetzt traegt ein offener Besuch das Etikett
  // (`.tag`) neben dem Datum - die Titelzeile ist kurz, die Metazeile mit
  // Person und Betrag bricht bei 390px sonst um - und, wo der Server es
  // zugesteht, "Bezahlt" als EINE sichtbare Handlung der Endzone (D10);
  // bezahlt bleibt es ein leises Wort in der Metazeile.
  const pending = !hidden && !visit.paid_at;
  const meta = [
    showWorker ? (visit.worker_name || t('housekeeping.unnamedWorker')) : null,
    hidden ? visitTimeText(visit) : money(visit.total_amount),
    hidden || pending ? null : (paymentText ?? visitPaymentMeta(visit)),
  ].filter(Boolean).join(' · ');
  const tag = pending ? `<span class="tag housekeeping-visit-tag">${esc(t('housekeeping.paymentPending'))}</span>` : '';
  const pay = pending && visit.can_mark_paid && !readOnly() ? `
      <button type="button" class="btn btn--secondary btn--sm housekeeping-visit-pay" data-pay-visit="${esc(visit.id)}"
              aria-label="${esc(t('housekeeping.markPaidNamed', { date: visitDate }))}">${esc(t('housekeeping.markPaidShort'))}</button>` : '';
  return `
    <article class="list-row housekeeping-visit-row${className ? ` ${className}` : ''}">
      <button type="button" class="list-row__main list-row__main--interactive" data-open-visit="${esc(visit.id)}">
        <span class="list-row__name">${esc(dateText)}${tag}</span>
        <span class="list-row__meta">${esc(meta)}</span>
      </button>${pay}
      ${visitMenuHtml(visit, visitDate)}
    </article>`;
}

/** Der Mehr-Knopf einer Besuchszeile - leer, wo der Server nichts zugesteht. */
function visitMenuHtml(visit, visitDate) {
  if (readOnly()) return '';
  const id = esc(visit.id);
  return rowMenuHtml({
    id: `housekeeping-visit-menu-${id}`,
    label: t('common.moreActionsNamed', { name: visitDate }),
    items: [
      visit.can_edit
        ? { action: 'edit-visit', icon: 'pencil', label: t('common.edit'), attrs: { 'data-edit-visit': visit.id } }
        : null,
      // Bezahlen steht als sichtbare Handlung in der Zeile (visitRowHtml) -
      // im Menue nur noch, wo die Zeile keine Betraege zeigt.
      !visit.paid_at && visit.can_mark_paid && amountsHidden(visit.total_amount)
        ? { action: 'pay-visit', icon: 'banknote', label: t('housekeeping.markPaid'), attrs: { 'data-pay-visit': visit.id } }
        : null,
      visit.can_delete
        ? { action: 'delete-visit', icon: 'trash-2', label: t('common.delete'), danger: true, attrs: { 'data-delete-visit': visit.id } }
        : null,
    ],
  });
}

/**
 * Verdrahtet die Besuchszeilen einer Liste - in allen drei Reitern derselbe
 * Satz Wege. `refresh` laedt nach und zeichnet den Reiter neu.
 */
function wireVisitRows(content, visits, refresh, { onEdit } = {}) {
  installPopoverMenus(content);
  const find = (id) => visits.find((item) => String(item.id) === String(id));
  content.querySelectorAll('[data-open-visit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const visit = find(btn.dataset.openVisit);
      if (visit) openVisitReportModal(visit, null, { onRefresh: () => { if (content.isConnected) return refresh(); } });
    });
  });
  // Alles darunter schreibt; bei `read` haengt es gar nicht erst.
  if (readOnly()) return;
  content.querySelectorAll('[data-edit-visit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const visit = find(btn.dataset.editVisit);
      if (visit) (onEdit ? onEdit(visit) : openVisitEditModal(visit, content));
    });
  });
  content.querySelectorAll('[data-pay-visit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const visit = find(btn.dataset.payVisit);
      if (visit) payVisit(visit, refresh);
    });
  });
  content.querySelectorAll('[data-delete-visit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const visit = find(btn.dataset.deleteVisit);
      if (visit) deleteVisitWithUndo(content, visit, refresh);
    });
  });
}

/**
 * BESUCH LOESCHEN MIT RUECKWEG (Critique R24, G2-Quer-P2-2; DESIGN.md "Es gibt
 * zwei Rueckwege"). Bis hierher fragte ein Dialog vorher und der Toast sagte
 * danach "Besuch geloescht." ohne Rueckgaengig. Ein Besuch ist kein BEHAELTER:
 * Kalendereintrag und Zahlungsaufgabe sind seine Ableitungen, kein Inhalt, den
 * jemand angelegt hat - also der Normalfall. Die Zeile geht sofort, der Toast
 * nennt den Tag, und am Server geschieht bis zum Ende der Frist nichts
 * (`scheduleUndoableDelete`); erst dann gehen Termin, Zahlungsaufgabe und die
 * Kopie beim Kalenderdienst mit.
 */
function deleteVisitWithUndo(content, visit, refresh) {
  if (readOnly()) return;
  // Die Zeile klappt aus, die Nachbarn ruecken nach (wie beim Loeschen einer
  // Arbeit). Zurueck kommt sie mit dem Neuzeichnen: am Server ist sie ja noch.
  const row = content.querySelector(`[data-open-visit="${CSS.escape(String(visit.id))}"]`)?.closest('.list-row') ?? null;
  // Nach der Bewegung geht sie aus dem Baum - eine ausgeblendete Zeile liesse
  // ihren Platz im Traeger stehen (gemessen: Luecke ueber der naechsten Zeile).
  const gone = collapseRow(row).then(() => { if (row?.isConnected) row.remove(); });
  const date = dateText(visit.check_in);
  scheduleUndoableDelete({
    message: t('housekeeping.visitDeletedNamed', { date }),
    commit: async () => {
      // Schon geloescht (eine andere Person war schneller) ist erledigt.
      await deleteUnlessGone(`/housekeeping/visits/${visit.id}`, 'housekeeping_visit_not_found');
      if (content.isConnected) await refresh();
    },
    restore: async (err) => {
      await gone;
      if (content.isConnected) await refresh();
      if (err) reportWriteError(err);
    },
  });
}

/* Warum die Knoepfe fehlen, steht in der Metazeile, wo der Zahlstatus die
 * Zeile ohnehin beschreibt - nicht als Tooltip an einem Knopf, den es nicht gibt.
 * Bei `housekeeping: read` ist „nur durch einen Admin" nicht der Grund: dort
 * fehlen die Knoepfe an JEDEM Besuch, bezahlt oder nicht. Die Zeile nennt dann
 * nur den Zahlstatus. */
function visitPaymentMeta(visit) {
  if (!visit.paid_at) return t('housekeeping.paymentPending');
  if (visit.can_edit || readOnly()) return t('housekeeping.paymentPaid');
  return `${t('housekeeping.paymentPaid')} · ${t('housekeeping.settledAdminOnly')}`;
}

function currentMonthKey() {
  return state.currentMonth || todayKey().slice(0, 7);
}

function shiftMonth(ym, dir) {
  const [year, monthIndex] = ym.split('-').map(Number);
  const d = new Date(year, monthIndex - 1 + dir, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function reportVisitsPath(monthValue) {
  return `/housekeeping/visits?month=${encodeURIComponent(monthValue)}`;
}

function applyVisitReport(data) {
  state.visitReport = data || { visits: [], totals: {} };
  state.reports = state.visitReport.visits || [];
}

/* Monats-Stepper des Berichte-Tabs (#1137) in der Grammatik, die Budget
 * vorgibt und #1164 fuer Kalender und Mahlzeiten uebernimmt: Pfeil, Monat,
 * Pfeil, dahinter der Reset, und der Reset ist im laufenden Monat verborgen.
 * Die Pfeile beschreiben sich ueber den Monat, damit ein Screenreader nach dem
 * Schritt auch sagt, wo er gelandet ist.
 *
 * UEBER DEM INHALT, NICHT IN DER KARTE (Critique 2026-09-26, A3 P2-4) - und
 * seit R17 UNTER DEN REITERN statt im Kopf: dort schob er die Reiterleiste
 * mobil um eine Zeile nach unten. Er steht in der Zeile zwischen Kopf und
 * Inhalt (#housekeeping-period, Begruendung in renderShell()).
 *
 * VERBORGEN PER `.is-current` + `inert`, NICHT PER `hidden` - dieselbe Regel
 * wie Budget und Kalender (#1200): `hidden` nahm den Reset aus dem Fluss, das
 * Label wuchs in den freien Platz, und der Weiter-Pfeil ruckte um die
 * Knopfbreite, sobald man den laufenden Monat verliess. */
function reportMonthNavHtml(shownMonth, isCurrentMonth) {
  // Markup und Reihenfolge kommen aus dem EINEN Baustein (utils/period-stepper.js).
  const keys = periodArrowKeys();
  return periodStepperHtml({
    prev: { id: 'housekeeping-report-prev', label: t('housekeeping.prevMonth'), keys: keys.prev, attrs: { 'aria-describedby': 'housekeeping-report-month' } },
    value: { id: 'housekeeping-report-month', className: `housekeeping-month-nav__label${isCurrentMonth ? '' : ' period-stepper__value--away'}`, text: formatMonthLabel(shownMonth) },
    next: { id: 'housekeeping-report-next', label: t('housekeeping.nextMonth'), keys: keys.next, attrs: { 'aria-describedby': 'housekeeping-report-month' } },
    reset: { id: 'housekeeping-report-current', className: 'housekeeping-month-nav__current', label: t('housekeeping.currentMonth'), current: isCurrentMonth },
  });
}

/* Ab dieser Breite steht der Zeitraum in der Titelzeile: dieselbe Schwelle,
 * ab der die Kopf-Pille andockt (dockFabIntoToolbar in router.js) und der
 * Aktions-Slot die Titelzeile auf einer Hoehe haelt (housekeeping.css). */
const REPORT_PERIOD_HEAD_QUERY = '(min-width: 1024px)';

/**
 * Haengt den Zeitraum-Slot an seinen Platz: `inHead` = Center-Slot der
 * Titelzeile (vor den Aktionen), sonst die Zeile zwischen Kopf und Inhalt.
 * Der Knoten wandert samt Stepper und Zuhoerern; steht er schon richtig,
 * passiert nichts (ein erneutes Einhaengen naehme dem Pfeil den Fokus).
 */
function placeReportPeriod(page, inHead) {
  const slot = page?.querySelector?.('#housekeeping-period');
  const head = page?.querySelector?.('.housekeeping-toolbar');
  if (!slot || !head) return;
  const actions = head.querySelector('.page-toolbar__actions');
  if (inHead && actions) {
    if (slot.parentNode !== head) head.insertBefore(slot, actions);
    slot.classList.add('page-toolbar__center');
  } else {
    if (slot.parentNode === head) head.after(slot);
    slot.classList.remove('page-toolbar__center');
  }
}

let reportPeriodMedia = null;
let reportPeriodMediaHandler = null;

/* Die Seite entsteht bei jedem Aufruf neu: der alte Zuhoerer faellt, bevor der
 * neue haengt, sonst verschoebe jede fruehere Seite ihren abgehaengten Slot. */
function watchReportPeriodPlace(page) {
  if (reportPeriodMedia && reportPeriodMediaHandler) {
    reportPeriodMedia.removeEventListener('change', reportPeriodMediaHandler);
  }
  reportPeriodMedia = typeof window.matchMedia === 'function' ? window.matchMedia(REPORT_PERIOD_HEAD_QUERY) : null;
  reportPeriodMediaHandler = null;
  if (!reportPeriodMedia) return;
  reportPeriodMediaHandler = (event) => placeReportPeriod(page, event.matches);
  reportPeriodMedia.addEventListener('change', reportPeriodMediaHandler);
  placeReportPeriod(page, reportPeriodMedia.matches);
}

/** Der Zeitraum-Slot (Titelzeile oder Zeile unter den Reitern) der Seite, zu der `content` gehoert. */
function reportPeriodSlot(content) {
  return content?.closest?.('.housekeeping-page')?.querySelector('#housekeeping-period') ?? null;
}

/**
 * Stellt die Zeitraum-Zeile auf den Tab ein: im Berichte-Tab der Stepper
 * des angezeigten Monats, sonst ein leerer, verborgener Slot.
 *
 * Steht der Stepper schon, werden nur Label und Reset nachgezogen, nicht die
 * Knoepfe neu gebaut: sonst verloere der Pfeil, auf dem jemand gerade den Monat
 * schaltet, nach jedem Schritt den Fokus.
 */
function syncReportPeriod(content) {
  const slot = reportPeriodSlot(content);
  if (!slot) return null;
  if (state.tab !== 'reports') {
    slot.replaceChildren();
    slot.hidden = true;
    return slot;
  }
  const shownMonth = state.visitReport?.month || currentMonthKey();
  const isCurrentMonth = shownMonth === currentMonthKey();
  const label = slot.querySelector('#housekeeping-report-month');
  const reset = slot.querySelector('#housekeeping-report-current');
  if (label && reset) {
    label.textContent = formatMonthLabel(shownMonth);
    // Verbergen, Fokus-Uebergabe und `inert`: die eine Regel in period-stepper.js.
    syncPeriodReset(slot, { reset: '#housekeeping-report-current', isCurrent: isCurrentMonth, prev: '#housekeeping-report-prev', next: '#housekeeping-report-next' });
  } else {
    slot.replaceChildren();
    slot.insertAdjacentHTML('beforeend', reportMonthNavHtml(shownMonth, isCurrentMonth));
    slot.querySelector('#housekeeping-report-prev')?.addEventListener('click', () => stepReportMonth(content, -1));
    slot.querySelector('#housekeeping-report-next')?.addEventListener('click', () => stepReportMonth(content, 1));
    slot.querySelector('#housekeeping-report-current')?.addEventListener('click', () => (
      showReportMonth(content, currentMonthKey(), 'housekeeping-report-current')
    ));
    // Links/Rechts blaettern am Stepper (utils/period-stepper.js, Critique R21).
    wirePeriodArrowKeys(slot);
    if (window.lucide) window.lucide.createIcons({ el: slot });
  }
  slot.hidden = false;
  return slot;
}

let reportMonthRequest = 0;

/* Welcher Bericht gilt, entscheidet der START seines Abrufs, nicht die Art
 * (#1174). Schritte und Neuladen ziehen dieselbe Nummer, und angewandt wird nur
 * eine Antwort, die spaeter gestartet ist als der Bericht, der gerade gilt.
 * Vorher verwarf loadData() seine Antwort, sobald irgendein Schritt BEGONNEN
 * hatte - auch einer, der danach scheiterte: der Bericht fiel auf den Stand vor
 * dem Bezahlen zurueck. Umgekehrt ueberschrieb ein vor der Aktion gestarteter
 * Schritt das spaetere Neuladen. Beides faengt der Startzeitpunkt. */
let reportFetchSeq = 0;
let appliedReportSeq = 0;
// Nummer des juengsten Schritts, solange er laeuft; ein ueberholter Schritt
// raeumt sie nicht, und ein veralteter Wert ist kleiner als jedes spaetere Neuladen.
let reportStepInFlight = 0;

/* Der gewaehlte Monat ist SEITENZUSTAND (#1137): loadData() liest ihn bei
 * jedem Neuladen. Gesetzt wird er vor dem Abruf, damit zwei schnelle Schritte
 * zwei Monate weit gehen; eine Antwort, die ein spaeterer Klick schon
 * ueberholt hat, wird verworfen, und ein Fehler stellt den Monat zurueck. */
async function showReportMonth(content, monthValue, focusId = null) {
  // Richtung gegen den Monat, den der Bericht gerade ZEIGT ('YYYY-MM' als Text):
  // der neue Monat kommt von der Seite, zu der man blaettert (swapPeriod).
  const shownBefore = state.visitReport?.month || currentMonthKey();
  const towards = monthValue === shownBefore ? 0 : (monthValue < shownBefore ? -1 : 1);
  state.reportMonth = monthValue === currentMonthKey() ? null : monthValue;
  const request = ++reportMonthRequest;
  const seq = ++reportFetchSeq;
  reportStepInFlight = seq;
  try {
    const res = await api.get(reportVisitsPath(monthValue));
    if (request !== reportMonthRequest) return;
    reportStepInFlight = 0;
    // Ein Neuladen, das NACH diesem Schritt gestartet ist, hat denselben Monat
    // schon frischer angewandt: dann bleibt dessen Stand, gerendert wird trotzdem.
    if (seq > appliedReportSeq) {
      applyVisitReport(res.data || { month: monthValue, visits: [], totals: {} });
      appliedReportSeq = seq;
    }
    if (!content?.isConnected || state.tab !== 'reports') return;
    swapPeriod(content, towards, () => renderReports(content));
    // Der Reset verschwindet im laufenden Monat - dann bleibt der Fokus am
    // vorherigen Pfeil statt auf <body> zu fallen. Der Stepper steht in der
    // Zeitraum-Zeile ueber dem Inhalt, nicht im Inhalt.
    const head = reportPeriodSlot(content) ?? content;
    const target = focusId ? head.querySelector(`#${focusId}`) : null;
    (target && !target.inert ? target : head.querySelector('#housekeeping-report-prev'))
      ?.focus({ preventScroll: true });
  } catch (err) {
    if (request !== reportMonthRequest) return;
    reportStepInFlight = 0;
    // Zurueck auf den Monat, den der Bericht ZEIGT - nicht auf den Wert vor
    // diesem Aufruf: bei zwei schnellen Schritten war das schon das Ziel des
    // ersten, dessen Antwort verworfen wurde, und Anzeige und Stepper liefen
    // auseinander.
    const shown = state.visitReport?.month || currentMonthKey();
    state.reportMonth = shown === currentMonthKey() ? null : shown;
    reportLoadError(err);
  }
}

function stepReportMonth(content, dir) {
  const base = state.reportMonth || currentMonthKey();
  return showReportMonth(content, shiftMonth(base, dir),
    dir < 0 ? 'housekeeping-report-prev' : 'housekeeping-report-next');
}

/**
 * Der Berichte-Tab: die Kennzahlzeile des Monats, darunter die Besuche als
 * Zeilen. Den Monat waehlt der Stepper darueber (syncReportPeriod()).
 *
 * DIE KENNZAHLEN SPRECHEN WIE DIE DER BESUCHE: seit R24 (E2) beide Reiter als
 * statische Kurzzeile (`metricGlanceHtml({ everywhere })`), vorher
 * `.metric-card` und davor eine graue `--inset`-Fassung in einer Karte - zwei
 * KPI-Looks im selben Modul (Critique 2026-09-26, A3 P2-4).
 *
 * DIE BESUCHSZEILE IST EINE `.list-row` wie im Personal-Protokoll: Avatar |
 * Name + Datum, Betrag, Status | Aktionen. Vorher stand „Als bezahlt
 * markieren" als beschrifteter Knopf in der Zeile und der Bericht-Knopf
 * darunter in einer eigenen - mobil 197px pro Besuch. Bezahlen ist jetzt
 * dieselbe `.row-action` wie im Protokoll (`banknote`), beschriftet
 * per `aria-label` mit dem Datum der Zeile. Sichtbar steht das Datum ohne
 * Jahr: den Monat samt Jahr nennt der Stepper darueber, und mit Jahr brach die
 * Metazeile mobil um. Das `aria-label` behaelt das volle Datum.
 */
function renderReports(content) {
  content.replaceChildren();
  const totals = state.visitReport?.totals || {};
  const visits = state.reports || [];
  const shownMonth = state.visitReport?.month || currentMonthKey();
  const isCurrentMonth = shownMonth === currentMonthKey();
  const rows = visits.map((visit) => {
    const paid = !!visit.paid_at;
    const visitDate = dateText(visit.check_in);
    // Ohne Jahr: den Monat samt Jahr nennt der Stepper darueber. Das
    // `aria-label` der Aktionen behaelt das volle Datum.
    return visitRowHtml(visit, {
      dateText: formatDayMonth(visit.check_in),
      visitDate,
      paymentText: paid ? t('housekeeping.paymentPaid') : t('housekeeping.paymentPending'),
      className: 'list-row--tight housekeeping-report-item housekeeping-report-item--visit',
    });
  }).join('');

  // EINE KENNZAHLKARTE OBEN (Critique R24, E2): drei Karten standen als Turm in
  // der Seitenspalte (Besuche, Offen, Bezahlt) - mobil schon als Kurzzeile.
  // Jetzt in jeder Breite die Kurzzeile ueber der Liste (`everywhere`): die
  // offene Summe fuehrt (sie ist, was man hier nachsieht), Besuche und
  // Bezahltes stehen leise daneben. Ohne Betragsrecht (R20) fuehrt die Zahl
  // der Besuche.
  const noAmounts = amountsHidden(state.visitReport?.totals ?? null);
  const glance = noAmounts
    ? metricGlanceHtml({ label: t('housekeeping.reportVisitsCount'), value: String(visits.length), everywhere: true })
    : metricGlanceHtml({
      label: t('housekeeping.pendingPayments'),
      value: money(totals.pending || 0),
      lead: true,
      everywhere: true,
      flows: [
        { label: t('housekeeping.reportVisitsCount'), amount: String(visits.length) },
        { label: t('housekeeping.paymentPaid'), amount: money(totals.paid || 0) },
      ],
    });
  content.insertAdjacentHTML('beforeend', renderPageColumns({
    main: `
    ${glance}
    <section class="housekeeping-reports${rows ? ' row-carrier' : ''}" aria-label="${esc(t('housekeeping.recentReports'))}">
      ${rows || `<p class="housekeeping-muted">${esc(isCurrentMonth
    ? t('housekeeping.noVisitReports')
    : t('housekeeping.noVisitReportsInMonth', { month: formatMonthLabel(shownMonth) }))}</p>`}
    </section>`,
  }));
  if (window.lucide) window.lucide.createIcons({ el: content });
  syncReportPeriod(content);

  // Dieselben Wege wie in Uebersicht und Protokoll (wireVisitRows); bei
  // `read` haengen nur Monatswahl und Bericht.
  wireVisitRows(content, visits, async () => {
    await loadData();
    if (content.isConnected) renderReports(content);
  }, { onEdit: (visit) => openVisitEditModal(visit, content, { onDone: renderReports }) });
}

/* DER EINSATZBERICHT IST DIE LESEANSICHT EINES BESUCHS (#1265 P6). Bei
 * `housekeeping: read` - und an einem abgerechneten Besuch schon seit #1135 -
 * fuehrt jeder Weg zu einem Besuch hierher statt in den Einsatz-Dialog. Was
 * nur der Dialog zeigte, stand damit nirgends: die Arbeitszeit eines Besuchs
 * nach Stunden und der Beleg. Beides steht jetzt auch hier, in der Form, die der
 * Dialog ihm gibt: nach Stunden die Minuten und der daraus berechnete Betrag,
 * sonst der Tagessatz. */
function visitWorkDetailsHtml(visit) {
  if (amountsHidden(visit.daily_rate)) {
    return visit.rate_type === 'hourly' && visit.minutes_worked != null
      ? `
          <div><dt>${esc(t('housekeeping.minutesWorked'))}</dt><dd>${esc(visit.minutes_worked)}</dd></div>`
      : '';
  }
  if (visit.rate_type === 'hourly') {
    return `
          <div><dt>${esc(t('housekeeping.minutesWorked'))}</dt><dd>${esc(visit.minutes_worked ?? 0)}</dd></div>
          <div><dt>${esc(t('housekeeping.computedAmount'))}</dt><dd>${esc(money(visit.daily_rate))}</dd></div>`;
  }
  return `
          <div><dt>${esc(t('housekeeping.dailyRate'))}</dt><dd>${esc(money(visit.daily_rate))}</dd></div>`;
}

/* Der Beleg im Bericht - so weit das Dokumentenrecht das Lesen erlaubt, dieselbe
 * Stufe wie im Einsatz-Dialog (`receiptFieldHtml()`): bei `documents: none`
 * antwortet schon das Lesen mit 403, dort steht er nicht. Gesetzt heisst
 * sichtbar, ein Besuch ohne Beleg hat keine Zeile dafuer. */
function visitReceiptDetailHtml(visit) {
  if (pathAccess('/documents') === 'none') return '';
  if (receiptHiddenFromViewer(visit)) {
    return `
          <div><dt>${esc(t('housekeeping.receiptLabel'))}</dt><dd>${esc(t('documentAttach.lockedPrivate'))}</dd></div>`;
  }
  if (!visit.receipt_document_name) return '';
  return `
          <div><dt>${esc(t('housekeeping.receiptLabel'))}</dt><dd>${esc(visit.receipt_document_name)}</dd></div>`;
}

/* Der Besuch hat einen Beleg, den der Server diesem Betrachter nicht nennt
 * (#1358): ein privates Dokument einer anderen Person. `has_receipt` gehoert
 * dem Besuch, Name und ID dem Dokumente-Modul - beide kommen dann als `null`.
 * Die Stelle zeigt nur, DASS es ihn gibt, ohne Ablage zum Ersetzen: der Server
 * nimmt einen unsichtbaren Beleg weder weg noch tauscht er ihn, und das
 * Speichern schickt `null`, was dort "behalten" heisst. Gefragt wird nach der
 * Server-Regel, der maskierten ID - nicht nach dem Namen: ein Besuch mit
 * sichtbarer ID ohne Namensfeld oder mit leerem Namen gehoert dem Betrachter. */
function receiptHiddenFromViewer(visit) {
  return Boolean(visit.has_receipt) && visit.receipt_document_id == null;
}

/* `onRefresh` rendert die Ansicht neu, aus der der Bericht geoeffnet wurde (Uebersicht,
 * Personal, Deep-Link). Ohne ihn ist es der Berichte-Tab in `content`. */
function openVisitReportModal(visit, content = null, { onRefresh = null } = {}) {
  const paid = !!visit.paid_at;
  // Die Ruecknahme bietet nur an, wem der Server sie zugesteht
  // (`can_mark_unpaid`, #1136) - die Admin-Regel wird hier nicht nachgebaut.
  // Bei `housekeeping: read` liest der Bericht nur: weder Bezahlen noch
  // Zuruecknehmen, auch wenn die Felder aus einer aelteren Antwort stammen.
  const writable = !readOnly();
  // DER BERICHT IST EIN LESEBLATT (R23 S10, Critique G2 P2). Er trug
  // "Abbrechen" neben "Als bezahlt markieren" - Abbrechen von nichts, das
  // Blatt schliesst das X - und keinen Weg zum Bearbeiten, den es nur im
  // Mehr-Menue der Zeile gab. Jetzt: Bearbeiten (wo der Server es zugesteht)
  // und die Zahlung; ist keine Zahlung offen, ist Bearbeiten die Hauptaktion.
  const editable = writable && visit.can_edit;
  let footerAction = '';
  if (writable && visit.can_mark_paid) {
    footerAction = `
          <button class="btn btn--primary" type="button" id="visit-report-pay">
            <i data-lucide="check" class="icon-sm" aria-hidden="true"></i>${esc(t('housekeeping.markPaid'))}
          </button>`;
  } else if (writable && visit.can_mark_unpaid) {
    footerAction = `
          <button class="btn btn--secondary" type="button" id="visit-report-unpay">
            <i data-lucide="rotate-ccw" class="icon-sm" aria-hidden="true"></i>${esc(t('housekeeping.markUnpaid'))}
          </button>`;
  }
  openModal({
    title: t('housekeeping.visitReportDetails'),
    size: 'md',
    content: `
      <div class="housekeeping-report-modal">
        <div class="housekeeping-staff-row">
          <div class="housekeeping-avatar" style="background:${esc(visit.worker_avatar_color) || 'var(--module-housekeeping)'}">
            ${visit.worker_avatar_data ? `<img src="${esc(visit.worker_avatar_data)}" alt="${esc(visit.worker_name || '')}">` : esc(initials(visit.worker_name || 'HK'))}
          </div>
          <div>
            <strong>${esc(visit.worker_name || t('housekeeping.unnamedWorker'))}</strong>
            ${amountsHidden(visit.total_amount) ? '' : `<span>${esc(scheduleLabel(visit.payment_schedule))}</span>`}
          </div>
        </div>
        <dl class="housekeeping-report-details">
          <div><dt>${esc(t('housekeeping.visitDate'))}</dt><dd>${esc(dateText(visit.check_in, { weekday: true }))} · ${esc(amountsHidden(visit.total_amount) ? visitTimeText(visit) : formatTime(visit.check_in))}</dd></div>
          ${visitWorkDetailsHtml(visit)}
          ${amountsHidden(visit.total_amount) ? '' : `
          <div><dt>${esc(t('housekeeping.extras'))}</dt><dd>${esc(money(visit.extras))}</dd></div>
          <div><dt>${esc(t('housekeeping.totalPayment'))}</dt><dd>${esc(money(visit.total_amount))}</dd></div>
          <div><dt>${esc(t('housekeeping.paymentStatus'))}</dt><dd>${esc(paid ? t('housekeeping.paymentPaid') : t('housekeeping.paymentPending'))}</dd></div>`}
          ${visit.payment_task_id ? `<div><dt>${esc(t('housekeeping.paymentTask'))}</dt><dd>#${esc(visit.payment_task_id)}</dd></div>` : ''}
          ${visit.calendar_event_id ? `<div><dt>${esc(t('housekeeping.calendarEvent'))}</dt><dd>#${esc(visit.calendar_event_id)}</dd></div>` : ''}
          ${visitReceiptDetailHtml(visit)}
        </dl>
        ${footerAction || editable ? `
        <div class="modal-panel__footer modal-panel__footer--plain">
          ${editable ? `<button class="btn ${visit.can_mark_paid ? 'btn--secondary' : 'btn--primary'}" type="button" id="visit-report-edit">
            <i data-lucide="pencil" class="icon-sm" aria-hidden="true"></i>${esc(t('common.edit'))}
          </button>` : ''}
          ${footerAction}
        </div>` : ''}
      </div>
    `,
    onSave(panel) {
      panel.querySelector('#visit-report-edit')?.addEventListener('click', () => {
        closeModal({ force: true });
        openVisitEditModal(visit, content, {
          onDone: async () => {
            if (onRefresh) await onRefresh();
            else if (content?.isConnected) renderReports(content);
            refocusAfterRender();
          },
        });
      });
      panel.querySelector('#visit-report-pay')?.addEventListener('click', () => payVisit(visit, async () => {
        closeModal({ force: true });
        await loadData();
        if (onRefresh) await onRefresh();
        else if (content?.isConnected) renderReports(content);
        refocusAfterRender();
      }));
      panel.querySelector('#visit-report-unpay')?.addEventListener('click', () => unpayVisit(visit, async () => {
        closeModal({ force: true });
        await loadData();
        if (onRefresh) await onRefresh();
        else if (content?.isConnected) renderReports(content);
        refocusAfterRender();
      }));
    },
  });
}

function renderStaff(content) {
  content.replaceChildren();
  const workerRows = state.workers.map((item) => `
    <!-- Auswahl haengt am Namens-BUTTON, nicht am article: role=button auf dem
         Container ist fuer <article> keine erlaubte Rolle und machte den
         Edit-Button zum verschachtelten Interaktiven (axe). Der article bleibt
         Maus-Klickflaeche ueber data-select-worker + Delegation. -->
    <article class="housekeeping-staff-row ${String(state.selectedStaffId || '') === String(item.id) ? 'housekeeping-staff-row--active' : ''}"
             data-select-worker="${item.id}">
      <div class="housekeeping-avatar" style="background:${esc(item.avatar_color) || 'var(--module-housekeeping)'}">
        ${item.avatar_data ? `<img src="${esc(item.avatar_data)}" alt="${esc(item.display_name)}">` : esc(initials(item.display_name))}
      </div>
      <button class="housekeeping-staff-row__select" type="button">
        <strong>${esc(item.display_name)}</strong>
        <span>${esc(item.phone || item.email || '')}</span>
      </button>
      ${!mayManageWorkers() ? `
      <button class="row-action" type="button" data-open-worker="${item.id}"
              aria-label="${esc(t('housekeeping.openWorkerProfile'))}: ${esc(item.display_name)}">
        <i data-lucide="id-card" aria-hidden="true"></i>
      </button>` : `
      <button class="row-action" type="button" data-edit-worker="${item.id}" aria-label="${esc(t('common.editNamed', { name: item.display_name }))}">
        <i data-lucide="edit-2" aria-hidden="true"></i>
      </button>`}
    </article>
  `).join('');
  // Personen links, das Protokoll der gewaehlten Person ab der Split-Schwelle
  // daneben (mobil darunter, wie bisher).
  // „Haushaltshilfen" unter dem Reiter „Haushaltshilfen" nennt die Ebene ein
  // zweites Mal (#1723: Reiter und Ueberschrift tragen dasselbe Wort, vorher
  // hiess der Reiter „Personal"). Die Ueberschrift haelt die Gliederung, sie
  // steht nicht da - wie „Praemien" in den Belohnungen (test-typography.js).
  content.insertAdjacentHTML('beforeend', renderPageColumns({
    main: `
    <section class="housekeeping-section">
      <h2 class="sr-only">${esc(t('housekeeping.staffTitle'))}</h2>
      <div class="housekeeping-card">
      <div class="housekeeping-staff-list">
        ${workerRows || `<p class="housekeeping-muted">${esc(t('housekeeping.noWorkers'))}</p>`}
      </div>
      </div>
    </section>`,
    rail: state.selectedStaffId ? renderStaffVisitLog() : '',
  }));

  content.querySelectorAll('[data-select-worker]').forEach((row) => {
    const select = async () => {
      state.selectedStaffId = row.dataset.selectWorker;
      try {
        await loadStaffVisits();
        renderStaff(content);
      } catch (err) {
        reportLoadError(err);
      }
    };
    // Enter/Space auf dem Namens-Button feuert dessen nativen click und
    // bubbelt hierher - ein eigener keydown-Handler entfiele als Doppelung.
    row.addEventListener('click', (event) => {
      if (event.target.closest('[data-edit-worker], [data-open-worker]')) return;
      select();
    });
  });
  // Bei `read` fuehrt das Profil in die Leseansicht (wie der Bericht-Knopf
  // an einer Besuchszeile) - Kontaktdaten, Geburtstag, Tarif und Notizen
  // stuenden sonst nur im Bearbeiten-Dialog, und der geht bei `read` nicht auf.
  content.querySelectorAll('[data-open-worker]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const worker = state.workers.find((item) => String(item.id) === btn.dataset.openWorker);
      if (worker) openStaffReadModal(worker);
    });
  });
  content.querySelector('#housekeeping-staff-month')?.addEventListener('change', async (event) => {
    state.staffLogMonth = event.currentTarget.value || todayKey().slice(0, 7);
    try {
      await loadStaffVisits();
      renderStaff(content);
    } catch (err) {
      reportLoadError(err);
    }
  });
  // Die Besuchszeilen (Bericht lesen; Bearbeiten, Bezahlen, Loeschen im
  // Mehr-Knopf) verdrahtet wireVisitRows - bei `read` nur den Bericht.
  wireVisitRows(content, state.staffVisits, async () => {
    await loadData();
    await loadStaffVisits();
    if (content.isConnected) renderStaff(content);
  });
  // Alles darunter schreibt. Die lesenden Wege - Person waehlen, Monat, Bericht -
  // stehen deshalb davor und haengen auch bei `read`.
  if (!readOnly()) wireStaffWrites(content);
  if (window.lucide) window.lucide.createIcons({ el: content });
}

function wireStaffWrites(content) {
  content.querySelectorAll('[data-edit-worker]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const worker = state.workers.find((item) => String(item.id) === btn.dataset.editWorker) || null;
      openStaffModal(worker, content);
    });
  });
}

function renderStaffVisitLog() {
  const worker = state.workers.find((item) => String(item.id) === String(state.selectedStaffId));
  if (!worker) return '';
  const rows = state.staffVisits.map((visit) => {
    /* Die Zeile des Personal-Protokolls ist DIESELBE wie die der Übersicht -
     * die drei Aktionen sind der einzige Unterschied, und sie stehen in der
     * geteilten Bedienzone. Der Zahlstatus geht dabei nicht verloren: er steht
     * in der Metazeile, wo er die Zeile beschreibt, statt nur als Beschriftung
     * eines Knopfs, der ausgegraut ist. */
    return visitRowHtml(visit, {
      dateText: dateText(visit.check_in, { weekday: true }),
      visitDate: dateText(visit.check_in),
      showWorker: false,
      className: 'housekeeping-staff-log-row',
    });
  }).join('');
  return `
    <section class="housekeeping-section housekeeping-staff-log">
      <div class="housekeeping-section-heading">
        <div>
          <h2 class="u-section-title">${esc(t('housekeeping.staffLogTitle', { name: worker.display_name }))}</h2>
          <span>${esc(t('housekeeping.staffLogHint'))}</span>
        </div>
        <label class="housekeeping-field housekeeping-field--inline">
          <span>${esc(t('housekeeping.filterMonth'))}</span>
          <input id="housekeeping-staff-month" type="month" value="${esc(state.staffLogMonth)}">
        </label>
      </div>
      <div class="housekeeping-card">
      <div class="housekeeping-staff-log-list">
        ${rows || `<p class="housekeeping-muted">${esc(t('housekeeping.noVisitReports'))}</p>`}
      </div>
      </div>
    </section>
  `;
}

function openTaskEditModal(task, content) {
  if (readOnly()) return;
  openModal({
    title: t('housekeeping.editTask'),
    size: 'md',
    content: `
      <form id="housekeeping-task-edit-form" class="housekeeping-worker-form" novalidate>
        <label class="housekeeping-field">
          <span>${esc(t('housekeeping.taskName'))}${REQUIRED_MARK}</span>
          <input name="name" required maxlength="200" value="${esc(task.name)}">
        </label>
        <label class="housekeeping-field">
          <span>${esc(t('housekeeping.taskArea'))}${REQUIRED_MARK}</span>
          <input name="area" required maxlength="100" autocomplete="off" list="${AREA_LIST_ID}" value="${esc(task.area)}">
          ${areaDatalistHtml()}
        </label>
        <div class="housekeeping-field">
          <span id="housekeeping-edit-frequency-label">${esc(t('housekeeping.taskFrequency'))}${REQUIRED_MARK}</span>
          ${intervalSentenceHtml({
            key: 'common.everyNDays', labelledBy: 'housekeeping-edit-frequency-label', count: task.frequency_days,
            countHtml: `<input name="frequency_days" required inputmode="numeric" type="number" min="1" step="1" value="${esc(task.frequency_days)}" aria-label="${esc(t('housekeeping.taskFrequency'))}">`,
          })}
        </div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--danger-outline" type="button" data-delete-task="${esc(task.id)}"
                  aria-label="${esc(t('common.deleteNamed', { name: task.name }))}">
            <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${esc(t('common.delete'))}
          </button>
          <button class="btn btn--secondary" type="button" data-action="close-modal">${esc(t('common.cancel'))}</button>
          <button class="btn btn--primary" type="submit">${esc(t('common.save'))}</button>
        </div>
      </form>
    `,
    onSave: (panel) => {
      // LOESCHEN STEHT HIER, nicht mehr in der Zeile (taskRowHtml()): der eine
      // feste Ort am Desktop und der Tastaturweg. Der Dialog schliesst zuerst,
      // dann laeuft das widerrufbare Loeschen - der Toast traegt den Rueckweg.
      panel.querySelector('[data-delete-task]')?.addEventListener('click', () => {
        if (readOnly()) return;
        const edits = [...(content?.querySelectorAll?.('[data-edit-task]') ?? [])];
        const index = Math.max(0, edits.findIndex((el) => el.dataset.editTask === String(task.id)));
        closeModal({ force: true });
        // Die Zeile, von der der Dialog kam, gibt es nicht mehr: der Fokus
        // faellt auf den Nachbarn statt auf <body>. ERST NACH DEM NEUZEICHNEN:
        // deleteTask() klappt die Zeile aus und zeichnet danach. Ein Aufruf
        // gleich hier fand die alte Zeile noch vor, hielt den Fokus fuer heil
        // und tat nichts - und das Neuzeichnen liess ihn dann fallen.
        deleteTask(task, content, () => focusTaskRowAfterDelete(content, task.id, index));
      });
      panel.querySelector('#housekeeping-task-edit-form')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        // Der Dialog kann vor einem Rechtewechsel aufgegangen sein: dann
        // unterbleibt der Schreibvorgang, statt am 403 zu enden.
        if (readOnly()) return;
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des
        // Markups melden sich am Feld (constraintErrors, components/modal.js).
        if (reportFieldErrors(constraintErrors(event.currentTarget))) return;
        const fields = event.currentTarget.elements;
        const frequencyDays = Number(fields.frequency_days.value);
        if (!fields.name.value.trim() || !fields.area.value.trim() || !Number.isInteger(frequencyDays) || frequencyDays < 1) return;
        const modalContext = captureModalContext();
        try {
          await api.patch(`/housekeeping/decay-tasks/${task.id}`, {
            name: fields.name.value.trim(),
            area: fields.area.value.trim(),
            frequency_days: frequencyDays,
          });
          window.yuvomi?.showToast(t('housekeeping.taskUpdatedToast'), 'success');
          await reloadAfterSave(() => loadData());
          closeModal({ force: true, context: modalContext });
          renderTasks(content);
        } catch (err) {
          await reportWriteError(err);
        }
      });
    },
  });
}

/**
 * Der Beleg im Einsatz-Dialog. Er schreibt in ein FREMDES Modul (#1265).
 *
 * Hochladen ist `POST /documents`, und der Server misst das als `documents`,
 * nicht als `housekeeping`. Wer die Haushaltshilfe pflegen, Dokumente aber nur
 * lesen darf, sah die Ablage, und das Speichern endete am 403 - vor dem
 * Einsatz selbst, der danach ungespeichert blieb. `applyModuleReadonly()` sieht
 * das nicht, es urteilt ueber das offene Nav-Modul. Gefragt wird deshalb AM
 * Bedienelement, mit dem Pfad, den die Handlung schreibt (Regel 1 in
 * utils/module-access.js), und in den drei Stufen des Anhangsfelds
 * (components/document-attach.js):
 *   - `write`: die Ablage wie bisher;
 *   - `read`: keine Ablage. Ein schon verknuepfter Beleg bleibt als Angabe
 *     stehen - gesetzt heisst sichtbar -, ohne Beleg faellt die Stelle weg;
 *   - `none`: nichts, dort antwortet schon das Lesen mit 403.
 * Die Verknuepfung selbst (`receipt_document_id`) speichert der Einsatz ueber
 * seinen eigenen Pfad, sie bleibt unangetastet.
 */
function receiptFieldHtml(visit) {
  if (pathAccess('/documents') !== 'none' && receiptHiddenFromViewer(visit)) {
    return `
        <dl class="housekeeping-report-details">
          <div><dt>${esc(t('housekeeping.receiptLabel'))}</dt><dd>${esc(t('documentAttach.lockedPrivate'))}</dd></div>
        </dl>`;
  }
  if (mayWritePath('/documents')) {
    return `
        <label class="document-dropzone" id="housekeeping-receipt-dropzone" for="housekeeping-receipt-file">
          <input class="sr-only" id="housekeeping-receipt-file" type="file" accept="image/png,image/jpeg,image/webp,application/pdf,text/plain,text/csv">
          <span class="document-dropzone__icon">
            <i data-lucide="receipt" aria-hidden="true"></i>
          </span>
          <span class="document-dropzone__title">${esc(t('housekeeping.receiptUploadTitle'))}</span>
          <span class="document-dropzone__hint">${esc(t('housekeeping.receiptUploadHint'))}</span>
          <span class="document-dropzone__file" id="housekeeping-receipt-selected" ${visit.receipt_document_name ? '' : 'hidden'}>
            ${esc(visit.receipt_document_name || '')}
          </span>
        </label>`;
  }
  if (pathAccess('/documents') === 'none' || !visit.receipt_document_name) return '';
  return `
        <dl class="housekeeping-report-details">
          <div><dt>${esc(t('housekeeping.receiptLabel'))}</dt><dd>${esc(visit.receipt_document_name)}</dd></div>
        </dl>`;
}

function openVisitEditModal(visit, content, { onDone } = {}) {
  // Der Riegel steht VOR jeder Vorbereitung, und ein bestehender Besuch geht
  // bei `read` als Leseansicht auf: der Einsatzbericht zeigt alles, was der
  // Dialog zeigt (Muster: `openNoteModal()` in notes.js, #1265 P1).
  if (readOnly()) {
    openVisitReportModal(visit);
    return;
  }
  const worker = state.workers.find((item) => String(item.id) === String(visit.worker_id)) || null;
  // Der Tag des Besuchs auf der Uhr des Haushalts, nicht `check_in.slice(0, 10)`
  // (der UTC-Tag, #1540). Er geht beim Speichern als `original_date` mit: der
  // Server verschiebt den Besuch um den Abstand zu DIESEM Tag, weil seine Uhr
  // ohne eingestellte Haushaltszone eine andere sein kann als die des Browsers.
  const visitDay = zonedDateKey(visit.check_in);
  openModal({
    title: t('housekeeping.editVisit'),
    size: 'md',
    content: `
      <form id="housekeeping-visit-form" class="housekeeping-worker-form" novalidate>
        <label class="housekeeping-field">
          <span>${esc(t('housekeeping.visitDate'))}</span>
          <yuvomi-datepicker name="date" type="date" value="${esc(visitDay)}"></yuvomi-datepicker>
        </label>
        <div class="housekeeping-form-grid"${amountsHidden(visit.daily_rate) ? ' hidden' : ''}>
          ${visit.rate_type === 'hourly' ? `
            <label class="housekeeping-field">
              <span>${esc(t('housekeeping.minutesWorked'))}</span>
              <input name="minutes_worked" type="number" min="0" step="1" inputmode="numeric" id="hk-visit-minutes" value="${esc(visit.minutes_worked ?? 0)}">
            </label>
            <label class="housekeeping-field">
              <span>${esc(t('housekeeping.computedAmount'))}</span>
              <output id="hk-visit-computed">${esc(money(visit.daily_rate ?? 0))}</output>
            </label>
          ` : `
            <label class="housekeeping-field">
              <span>${esc(t('housekeeping.dailyRate'))}</span>
              <input name="daily_rate"${amountInputAttrs(state.currency, visit.daily_rate ?? 0)}>
            </label>
          `}
          <label class="housekeeping-field">
            <span>${esc(t('housekeeping.extras'))}</span>
            <input name="extras"${amountInputAttrs(state.currency, visit.extras ?? 0)}>
          </label>
        </div>
        ${receiptFieldHtml(visit)}
        <div class="modal-panel__footer">
          <button class="btn btn--secondary" type="button" data-action="close-modal">${esc(t('common.cancel'))}</button>
          <button class="btn btn--primary" type="submit">${esc(t('common.save'))}</button>
        </div>
      </form>
    `,
    onSave: (panel) => {
      panel.querySelector('#housekeeping-visit-form')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (readOnly()) return;
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des
        // Markups melden sich am Feld (constraintErrors, components/modal.js).
        if (reportFieldErrors(constraintErrors(event.currentTarget))) return;
        const form = event.currentTarget;
        const fields = form.elements;
        const dateValue = fields.date.value;
        const minutesWorked = visit.rate_type === 'hourly'
          ? Number(fields.minutes_worked?.value || 0)
          : null;
        // Die Betraege als TEXT (D1): "1.200" unter de ist abgewiesen und am
        // Feld benannt, nie still 1,2. 0 ist erlaubt, leer zaehlt als 0. Ein
        // Bestandswert neben dem Raster bleibt unangetastet speicherbar.
        if (reportFieldErrors([
          visit.rate_type !== 'hourly' && amountFieldError(fields.daily_rate, state.currency, { sign: 'nonNegative', original: visit.daily_rate ?? null }),
          amountFieldError(fields.extras, state.currency, { sign: 'nonNegative', original: visit.extras ?? null }),
        ])) return;
        const dailyRate = visit.rate_type === 'hourly'
          ? null
          : (parseAmountInput(fields.daily_rate.value) ?? 0);
        const extras = parseAmountInput(fields.extras.value) ?? 0;
        // Der zweite Riegel fuer den Beleg: ohne Schreibrecht auf die
        // Dokumente wird nichts hochgeladen, auch wenn ein Feld aus einem
        // aelteren Stand noch eine Datei traegt. Der Einsatz speichert dann
        // mit der Verknuepfung, die er schon hat. Ebenso bei einem Beleg,
        // den der Server nicht nennt (#1358): ihn ersetzen weist der Server
        // mit 403 ab, das hochgeladene Dokument bliebe verwaist liegen.
        const file = mayWritePath('/documents') && !receiptHiddenFromViewer(visit)
          ? panel.querySelector('#housekeeping-receipt-file')?.files?.[0]
          : null;
        // Ein Beleg ueber der Grenze ist kein Fehlschlag des Speicherns,
        // sondern eine Eingabe, die nicht durchgeht: Satz und Abbruch VOR
        // jeder Anfrage (#2258). Im try geworfen, ueberschrieb ihn das catch.
        if (file && file.size > maxUploadBytes()) {
          window.yuvomi?.showToast(t('documents.fileTooLarge', { size: maxUploadMb() }), 'danger');
          return;
        }
        let receiptDocumentId = visit.receipt_document_id || null;
        const modalContext = captureModalContext();
        try {
          if (file) {
            const receipt = await api.post('/documents', {
              name: t('housekeeping.receiptDocumentName', {
                name: worker?.display_name || t('housekeeping.unnamedWorker'),
                date: dateText(dateValue),
              }),
              description: t('housekeeping.receiptDocumentDescription', {
                name: worker?.display_name || t('housekeeping.unnamedWorker'),
                date: dateText(dateValue),
              }),
              category: 'finance',
              visibility: 'family',
              status: 'active',
              allowed_member_ids: [],
              original_name: file.name,
              content_data: await readFileAsDataUrl(file),
              folder_key: 'housekeeping',
              folder_name: t('documents.housekeepingFolder'),
            });
            receiptDocumentId = receipt.data?.id || receiptDocumentId;
          }
          await api.put(`/housekeeping/visits/${visit.id}`, {
            date: dateValue,
            original_date: visitDay,
            ...(visit.rate_type === 'hourly'
              ? { minutes_worked: minutesWorked }
              : { daily_rate: dailyRate }),
            extras,
            receipt_document_id: receiptDocumentId,
            ...visitTextPayload(worker, dateValue, dailyRate ?? visit.daily_rate, extras),
          });
          window.yuvomi?.showToast(t('housekeeping.visitSavedToast'), 'success');
          await reloadAfterSave(() => loadData());
          state.staffLogMonth = dateValue.slice(0, 7);
          await reloadAfterSave(() => loadStaffVisits());
          closeModal({ force: true, context: modalContext });
          (onDone || renderStaff)(content);
        } catch (err) {
          // Der Dialog bleibt offen mit der Eingabe; nur der Satz (#1909).
          window.yuvomi?.showToast(errorSentence(err), 'danger');
        }
      });
    },
  });
  const panel = document.querySelector('.modal-panel');
  if (visit.rate_type === 'hourly') {
    const minutesInput = panel?.querySelector('#hk-visit-minutes');
    const computedOutput = panel?.querySelector('#hk-visit-computed');
    function updateComputed() {
      if (!minutesInput || !computedOutput) return;
      const mins = Math.max(0, Number(minutesInput.value) || 0);
      const rounded = Math.round(mins / 15) * 15;
      const amount = (rounded / 60) * (Number(visit.hourly_rate) || 0);
      const fmt = getNumberFormat({ style: 'currency', currency: state.currency || 'EUR' });
      computedOutput.textContent = fmt.format(amount);
    }
    minutesInput?.addEventListener('input', updateComputed);
    updateComputed();
  }
  holdDocumentAttachStyle(panel?.querySelector('#housekeeping-receipt-dropzone'));
  const receiptInput = panel?.querySelector('#housekeeping-receipt-file');
  const receiptSelected = panel?.querySelector('#housekeeping-receipt-selected');
  receiptInput?.addEventListener('change', () => {
    const file = receiptInput.files?.[0];
    if (!receiptSelected) return;
    receiptSelected.hidden = !file && !visit.receipt_document_name;
    receiptSelected.textContent = file
      ? t('documents.selectedFileLabel', { name: file.name })
      : (visit.receipt_document_name || '');
  });
  if (window.lucide) window.lucide.createIcons({ el: panel });
}

/**
 * Das Profil einer Person bei `housekeeping: read`: Leseansicht, sonst nichts
 * (#1265 P6, Muster: `openNoteReadModal()` in notes.js, #1265 P1).
 *
 * Warum ein eigener Dialog und nicht der Bearbeiten-Dialog mit gesperrten
 * Feldern: jedes Stueck davon SCHREIBT - das Bild waehlt eine Datei, jedes Feld
 * ist eine Eingabe, die Fusszeile speichert. Uebrig bleiben die Werte, und genau
 * die zeigt dieser Dialog: alles, was der Bearbeiten-Dialog zeigt, und nichts,
 * was er nicht zeigt. Der Tarif erscheint wie dort nur mit dem Satz, der zur
 * Abrechnungsart gehoert.
 *
 * Die Antwort folgt dem DATENSATZ: ein leeres Feld (kein Benutzername, keine
 * E-Mail, keine Notiz) bekommt keine Zeile - ein Strich waere ein Wert, den es
 * nicht gibt. Die beiden Farben stehen als Farbfeld MIT ihrem Wert, damit die
 * Auskunft nicht allein an der Farbe haengt.
 */
function openStaffReadModal(worker) {
  const hourly = worker.rate_type === 'hourly';
  const row = (labelKey, valueHtml) => `
          <div><dt>${esc(t(labelKey))}</dt><dd>${valueHtml}</dd></div>`;
  const swatch = (color) => `<span class="housekeeping-swatch" style="--swatch:${esc(color)}" aria-hidden="true"></span>${esc(color)}`;
  openModal({
    title: t('housekeeping.profileTitle'),
    size: 'md',
    content: `
      <div class="housekeeping-report-modal" data-view="read">
        <div class="housekeeping-staff-row">
          <div class="housekeeping-avatar" style="background:${esc(worker.avatar_color) || 'var(--module-housekeeping)'}">
            ${worker.avatar_data ? `<img src="${esc(worker.avatar_data)}" alt="${esc(worker.display_name)}">` : esc(initials(worker.display_name))}
          </div>
          <div>
            <strong>${esc(worker.display_name)}</strong>
          </div>
        </div>
        <dl class="housekeeping-report-details">
          ${worker.username ? row('housekeeping.workerUsername', esc(worker.username)) : ''}
          ${worker.phone ? row('housekeeping.workerPhone', esc(worker.phone)) : ''}
          ${worker.email ? row('housekeeping.workerEmail', esc(worker.email)) : ''}
          ${worker.birth_date ? row('housekeeping.workerBirthDate', esc(birthDateText(worker.birth_date, worker.birth_year_unknown))) : ''}
          ${amountsHidden(worker.daily_rate) ? '' : `${row('housekeeping.rateType', esc(t(hourly ? 'housekeeping.rateHourly' : 'housekeeping.rateDaily')))}
          ${hourly
    ? row('housekeeping.hourlyRate', esc(money(worker.hourly_rate)))
    : row('housekeeping.dailyRate', esc(money(worker.daily_rate)))}
          ${row('housekeeping.paymentSchedule', esc(scheduleLabel(worker.payment_schedule)))}`}
          ${worker.calendar_color ? row('housekeeping.calendarColor', swatch(worker.calendar_color)) : ''}
          ${worker.avatar_color ? row('housekeeping.profileColor', swatch(worker.avatar_color)) : ''}
          ${worker.notes ? `
          <div class="housekeeping-report-details__block"><dt>${esc(t('housekeeping.workerNotes'))}</dt><dd>${esc(worker.notes)}</dd></div>` : ''}
        </dl>
      </div>
    `,
  });
}

function openStaffModal(worker, content, options = {}) {
  // Der Riegel steht VOR jeder Vorbereitung: der Anlegeweg entfaellt ganz, eine
  // bestehende Person geht als Leseansicht auf (wie `openNoteModal()`).
  if (!mayManageWorkers()) {
    if (worker) openStaffReadModal(worker);
    return;
  }
  const item = worker || {};
  state.workerAvatar = item.avatar_data ?? null;
  openModal({
    title: item.id ? t('housekeeping.editWorker') : t('housekeeping.addWorker'),
    initialFocus: dialogInitialFocus(Boolean(item.id)),
    size: 'lg',
    content: `
      <form id="housekeeping-worker-form" class="housekeeping-worker-form" novalidate>
        <input type="hidden" name="id" value="${esc(item.id || '')}">
        <div class="housekeeping-profile-editor">
          <button class="housekeeping-avatar housekeeping-avatar--lg" type="button" id="housekeeping-avatar-btn"
                  style="background:${esc(item.avatar_color) || 'var(--module-housekeeping)'}" aria-label="${esc(t('housekeeping.profilePicture'))}">
            ${item.avatar_data ? `<img src="${esc(item.avatar_data)}" alt="${esc(item.display_name || '')}">` : esc(initials(item.display_name || 'HK'))}
          </button>
          <input class="sr-only" type="file" id="housekeeping-avatar-file" accept="image/png,image/jpeg,image/webp"
                 aria-label="${esc(t('housekeeping.profilePicture'))}" tabindex="-1">
          <div class="housekeeping-profile-editor__fields">
            <label class="housekeeping-field">
              <span>${esc(t('housekeeping.workerName'))}${REQUIRED_MARK}</span>
              <input name="display_name" required maxlength="128" value="${esc(item.display_name || '')}">
            </label>
            <label class="housekeeping-field">
              <span>${esc(t('housekeeping.workerUsername'))}</span>
              <input name="username" maxlength="64" autocomplete="off" value="${esc(item.username || '')}">
            </label>
          </div>
        </div>
        ${/* NAME UND ABRECHNUNG OBEN, DER REST BENANNT DAHINTER (Critique R24,
              G2-Haushaltshilfe-P2-1). Fuenfzehn Felder standen offen in drei
              Spalten mit versetzten Zeilen (Telefon/E-Mail gegen Geburtstag),
              829 von 900px hoch. Was eine Haushaltshilfe ausmacht, ist wer sie
              ist und wie sie bezahlt wird - das steht oben. Kontakt,
              Geburtstag, Farben und Notizen liegen hinter "Weitere Angaben",
              beim Bearbeiten offen, sobald eines davon einen Wert traegt
              (DESIGN.md D4, dieselbe Regel wie die Buchung im Budget). */ ''}
        <div class="housekeeping-form-grid housekeeping-form-grid--wide housekeeping-billing">
          <label class="housekeeping-field">
            <span>${esc(t('housekeeping.rateType'))}</span>
            <select name="rate_type">
              <option value="daily"${(!item.rate_type || item.rate_type === 'daily') ? ' selected' : ''}>${esc(t('housekeeping.rateDaily'))}</option>
              <option value="hourly"${item.rate_type === 'hourly' ? ' selected' : ''}>${esc(t('housekeeping.rateHourly'))}</option>
            </select>
          </label>
          <label class="housekeeping-field" id="housekeeping-field-daily-rate">
            <span>${esc(t('housekeeping.dailyRate'))}</span>
            <input name="daily_rate"${amountInputAttrs(state.currency, item.daily_rate ?? 0)}>
          </label>
          <label class="housekeeping-field" id="housekeeping-field-hourly-rate"${(!item.rate_type || item.rate_type === 'daily') ? ' hidden' : ''}>
            <span>${esc(t('housekeeping.hourlyRate'))}</span>
            <input name="hourly_rate"${amountInputAttrs(state.currency, item.hourly_rate ?? 0)}>
          </label>
          <label class="housekeeping-field">
            <span>${esc(t('housekeeping.paymentSchedule'))}</span>
            <select name="payment_schedule">
              <option value="daily"${item.payment_schedule === 'daily' ? ' selected' : ''}>${esc(t('housekeeping.scheduleDaily'))}</option>
              <option value="twice_monthly"${item.payment_schedule === 'twice_monthly' ? ' selected' : ''}>${esc(t('housekeeping.scheduleTwiceMonthly'))}</option>
              <option value="monthly"${!item.payment_schedule || item.payment_schedule === 'monthly' ? ' selected' : ''}>${esc(t('housekeeping.scheduleMonthly'))}</option>
            </select>
          </label>
        </div>
        ${advancedSection(`
        <div class="housekeeping-form-grid housekeeping-form-grid--pair">
          <label class="housekeeping-field">
            <span>${esc(t('housekeeping.workerPhone'))}</span>
            <input name="phone" type="tel" autocomplete="tel" value="${esc(item.phone || '')}">
          </label>
          <label class="housekeeping-field">
            <span>${esc(t('housekeeping.workerEmail'))}</span>
            <input name="email" type="email" autocomplete="email" value="${esc(item.email || '')}">
          </label>
        </div>
        <div class="housekeeping-field">
          <span id="housekeeping-worker-birth-date-label">${esc(t('housekeeping.workerBirthDate'))}</span>
          ${birthDateControlHtml({
            id: 'housekeeping-worker-birth-date',
            value: item.birth_date || '',
            yearUnknown: item.birth_year_unknown,
          })}
        </div>
        <div class="housekeeping-field housekeeping-field--color">
          <span id="housekeeping-calendar-color-label">${esc(t('housekeeping.calendarColor'))}</span>
          ${colorPickerHtml({ name: 'calendar_color', value: item.calendar_color || USER_COLOR_DEFAULT, labelledBy: 'housekeeping-calendar-color-label' })}
        </div>
        <div class="housekeeping-field housekeeping-field--color">
          <span id="housekeeping-profile-color-label">${esc(t('housekeeping.profileColor'))}</span>
          ${colorPickerHtml({ name: 'avatar_color', value: item.avatar_color || USER_COLOR_DEFAULT, labelledBy: 'housekeeping-profile-color-label' })}
        </div>
        <label class="housekeeping-field">
          <span>${esc(t('housekeeping.workerNotes'))}</span>
          <textarea name="notes" rows="3" maxlength="5000">${esc(item.notes || '')}</textarea>
        </label>`, {
          hint: t('housekeeping.workerMoreHint'),
          open: Boolean(item.id && (item.phone || item.email || item.birth_date || item.notes)),
        })}
        <div class="modal-panel__footer">
          <button class="btn btn--secondary" type="button" data-action="close-modal">${esc(t('common.cancel'))}</button>
          <button class="btn btn--primary" type="submit">${esc(item.id ? t('common.save') : t('common.add'))}</button>
        </div>
      </form>
    `,
    onSave: (panel) => {
      wireColorPicker(panel);
      // Geburtstag ohne Jahr wie im Geburtstags-Editor (#2095).
      const workerBirthField = panel.querySelector('#housekeeping-worker-birth-date')
        ? wireBirthDateField(panel, 'housekeeping-worker-birth-date')
        : null;
      panel.querySelector('#housekeeping-worker-form')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!mayManageWorkers()) return;
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des
        // Markups melden sich am Feld (constraintErrors, components/modal.js).
        if (reportFieldErrors(constraintErrors(event.currentTarget))) return;
        const form = event.currentTarget;
        const fields = form.elements;
        // Der Satz als TEXT (D1): "1.200" unter de ist abgewiesen und am Feld
        // benannt, nie still 1,2. Ein Bestandssatz neben dem Raster bleibt
        // unangetastet speicherbar, ein neu eingegebener Wert nicht.
        const isHourly = fields.rate_type.value === 'hourly';
        const rateField = isHourly ? fields.hourly_rate : fields.daily_rate;
        const rateOriginal = isHourly ? item.hourly_rate : item.daily_rate;
        // Nur der Satz zum gewählten Tarif-Typ zählt. Der andere wird unten
        // trotzdem mitgesendet - dort geht der gespeicherte Wert raus, nicht
        // eine liegengebliebene Eingabe: wer 12,5 als Tagessatz tippt und dann
        // auf Stundensatz umstellt, schriebe sonst den ungeprüften Rest weg.
        const inactiveField = isHourly ? fields.daily_rate : fields.hourly_rate;
        const inactiveOriginal = isHourly ? item.daily_rate : item.hourly_rate;
        if (inactiveField) inactiveField.value = amountToInput(inactiveOriginal ?? 0, state.currency);
        if (reportFieldErrors([
          amountFieldError(rateField, state.currency, { sign: 'nonNegative', original: rateOriginal ?? null }),
        ])) return;
        const workerBirth = workerBirthField?.read() ?? { date: null, yearUnknown: false, complete: true };
        if (workerBirth.yearUnknown && !workerBirth.complete) {
          window.yuvomi?.showToast(t('birthdays.yearlessIncomplete'), 'warning');
          return;
        }
        const modalContext = captureModalContext();
        try {
          await api.post('/housekeeping/worker', {
            // Die ID als Zahl (#2810): Ziffern-Text nimmt der Server nur noch als Altform.
            id: Number(fields.id.value) || null,
            display_name: fields.display_name.value.trim(),
            username: fields.username.value.trim() || null,
            phone: fields.phone.value.trim() || null,
            email: fields.email.value.trim() || null,
            birth_date: workerBirth.date || null,
            birth_year_unknown: workerBirth.yearUnknown,
            daily_rate: parseAmountInput(fields.daily_rate.value) ?? 0,
            rate_type: fields.rate_type.value,
            hourly_rate: parseAmountInput(fields.hourly_rate?.value) ?? 0,
            payment_schedule: fields.payment_schedule.value,
            calendar_color: fields.calendar_color.value,
            avatar_color: fields.avatar_color.value,
            avatar_data: state.workerAvatar,
            notes: fields.notes.value.trim() || null,
          });
          // Eine neue Kraft kann ein Modul mitlesen: `othersCanRead` neu holen.
          await auth.me().catch(() => {});
          window.yuvomi?.showToast(t('housekeeping.workerSavedToast'), 'success');
          await reloadAfterSave(() => loadData());
          closeModal({ force: true, context: modalContext });
          if (typeof options.afterSave === 'function') options.afterSave();
          else renderStaff(content);
        } catch (err) {
          await reportWriteError(err);
        }
      });
    },
  });

  const panel = document.querySelector('.modal-panel');

  // Wire rate_type toggle to show/hide daily/hourly rate fields
  const rateTypeSelect = panel?.querySelector('[name="rate_type"]');
  const dailyRateField = panel?.querySelector('#housekeeping-field-daily-rate');
  const hourlyRateField = panel?.querySelector('#housekeeping-field-hourly-rate');
  function updateRateFields() {
    const isHourly = rateTypeSelect?.value === 'hourly';
    if (dailyRateField) dailyRateField.hidden = isHourly;
    if (hourlyRateField) hourlyRateField.hidden = !isHourly;
    // Das Label zu verstecken genügt nicht: ein verstecktes Feld nimmt weiter an
    // der Formularprüfung des Browsers teil. Ein liegengebliebener Tagessatz von
    // 12,5 blockierte damit unter JPY (Schrittweite 1) das Speichern, ohne dass
    // irgendwo etwas zu sehen war - der Absenden-Knopf tat schlicht nichts.
    // `disabled` nimmt das Feld aus der Prüfung; sein Wert bleibt lesbar, und
    // der Speicherpfad liest ihn direkt über form.elements, nicht über FormData.
    const dailyInput = dailyRateField?.querySelector('input');
    const hourlyInput = hourlyRateField?.querySelector('input');
    if (dailyInput) dailyInput.disabled = isHourly;
    if (hourlyInput) hourlyInput.disabled = !isHourly;
  }
  rateTypeSelect?.addEventListener('change', updateRateFields);
  // Einmal beim Öffnen: das Markup setzt zwar `hidden`, aber nicht `disabled` -
  // ohne diesen Aufruf bliebe das inaktive Feld von Anfang an in der Prüfung.
  updateRateFields();

  const avatarFile = panel?.querySelector('#housekeeping-avatar-file');
  const avatarButton = panel?.querySelector('#housekeeping-avatar-btn');
  avatarButton?.addEventListener('click', () => avatarFile?.click());
  avatarFile?.addEventListener('change', async () => {
    const file = avatarFile.files?.[0];
    if (!file) return;
    // Das Feld ist ein Transportmittel, kein Zustand - sofort leeren, wie
    // beim Kachelbild (`quick-links-manager.js`). Bleibt der Dateiname
    // stehen, feuert `change` beim nächsten Griff zu DERSELBEN Datei nicht
    // mehr, und „nochmal anders zuschneiden" täte gar nichts.
    avatarFile.value = '';
    let ImageProblemType = null;
    try {
      const { pickCroppedImage, ImageProblem } = await import('/utils/avatar-crop.js');
      ImageProblemType = ImageProblem;
      const cropped = await pickCroppedImage(file);
      if (cropped === undefined) return; // abgebrochen: bisheriges Bild bleibt
      state.workerAvatar = cropped;
      avatarButton.replaceChildren();
      avatarButton.insertAdjacentHTML('beforeend', `<img src="${esc(state.workerAvatar)}" alt="">`);
    } catch (err) {
      // Vorher verschwand hier JEDER Fehler in einem leeren `catch` - eine zu
      // große oder falsch getypte Datei sah aus wie ein Abbruch, und der
      // Reader warf ohnehin einen Error ohne Text. Jetzt gibt es eine Meldung:
      // die Pruefung des Bildes sagt ihren Satz, jeder andere Wurf den
      // allgemeinen, nie seinen eigenen, unuebersetzten Text (#1909).
      window.yuvomi?.showToast(
        ImageProblemType && err instanceof ImageProblemType ? err.sentence : t('common.errorGeneric'),
        'danger',
      );
    }
  });
  if (window.lucide) window.lucide.createIcons({ el: panel });
}

// `?editVisit=<id>` (die beiden Kalender-Termin-Klicks in `calendar.js` -
// `openEventDetail`/`openEventModal` - bauen diesen Link; keine Erinnerung
// oder Benachrichtigung tut das): der Fehlerfall war zuvor ein leerer `catch`
// - eine falsche, geloeschte oder fremde ID landete unauffaellig auf dem
// normalen Dashboard, nicht unterscheidbar von einem funktionierenden Link
// (#1139). Die fehlgeschlagene Kennung wird sofort aus der URL entfernt (nur
// sie: uebrige Parameter, Hash und `history.state` bleiben stehen, wie in
// `sync-calendar.js`/`documents-storage.js`), damit ein erneutes Rendern
// (Zurueck-Navigation, Reload) den Aufruf nicht wiederholt; ein erneuter
// Versuch ueber den Retry-Toast haelt die ID dafuer in diesem Closure fest.
// Jeder 4xx-Status ausser 429 (404 fehlt, 403 kein Zugriff, 400 z.B. eine
// verstuemmelte ID) ist ein Endzustand fuer dieselbe ID - ein Retry liefert
// nur denselben Fehler noch einmal. 429 dagegen ist voruebergehend: der
// `apiLimiter` erlaubt 300 Anfragen/Minute PRO IP, ein Haushalt hinter einem
// NAT teilt sich diese IP, und `api.js` traegt sogar `Retry-After` am
// `ApiError` - ein Retry kann hier durchaus gelingen. Neben 429 duerfen es
// also ein Serverfehler und ein Netzwerkproblem (kein Status) erneut
// versuchen. Der Satz ist der eines Ladefehlers (`loadErrorSentence`, #1909):
// der Einsatz, den es nicht mehr gibt, die Absage, die Bremse, Server und Netz
// in der Sprache des Nutzers, sonst der allgemeine Satz - nie der Text des
// Servers. Eine 403 kommt nur vom Modul-Gate (Wettrennen mit einem
// Rechteentzug), der Router leitet sonst vorher weg (siehe render()).
function describeDeepLinkError(err) {
  const status = err?.status;
  const isTransient = status == null || status >= 500 || status === 429;
  return { message: loadErrorSentence(err) ?? t('common.errorGeneric'), offerRetry: isTransient };
}

async function openVisitFromDeepLink(editVisitId, container, signal) {
  try {
    const res = await api.get(`/housekeeping/visits/${editVisitId}`);
    // Der Router bricht das Signal beim Seitenwechsel ab (`router.js`): kommt
    // die Antwort erst danach an, gehoert der Bildschirm laengst einer anderen
    // Seite - kein Modal mehr oeffnen.
    if (signal?.aborted) return;
    const visit = res.data;
    if (visit) {
      const content = container.querySelector('#housekeeping-content') || container;
      // Wer einen abgerechneten Besuch nicht aendern darf, bekommt den
      // Bericht statt eines Formulars, das erst beim Speichern scheitert (#1135) -
      // ebenso, wer die Haushaltshilfe nur lesen darf (#1265 P6).
      if (visit.can_edit && !readOnly()) openVisitEditModal(visit, content);
      else openVisitReportModal(visit, null, { onRefresh: () => renderCurrentTab(container) });
    }
  } catch (err) {
    // Nach einem Seitenwechsel zeigt `location` schon die NEUE Seite: das
    // `replaceState` traefe deren URL (und wuerde ihre Parameter und den
    // Router-State verwerfen), der Toast erschiene ueber der falschen Seite.
    if (signal?.aborted) return;
    const url = new URL(location.href);
    url.searchParams.delete('editVisit');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    const { message, offerRetry } = describeDeepLinkError(err);
    if (offerRetry) {
      window.yuvomi?.showToast(message, 'danger', 6000, {
        label: t('common.retry'),
        onClick: () => {
          // Der Toast lebt bis zu 6 s weiter - auch ueber einen Seitenwechsel
          // hinaus. Ein Klick darf dann das Bearbeiten-Modal nicht ueber einer
          // fremden Seite oeffnen.
          if (signal?.aborted) return;
          openVisitFromDeepLink(editVisitId, container, signal);
        },
      });
    } else {
      window.yuvomi?.showToast(message, 'danger');
    }
  }
}

export async function render(container, { signal } = {}) {
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <section class="housekeeping-page app-page app-page--dashboard app-page--columns housekeeping-page--loading" data-composition="dashboard" aria-busy="true">
      ${renderSkeletonList({ rows: 6, lines: 2 })}
    </section>
  `);
  try {
    await loadData();
    renderShell(container);
    const editVisitId = new URLSearchParams(window.location.search).get('editVisit');
    if (editVisitId) await openVisitFromDeepLink(editVisitId, container, signal);
  } catch (err) {
    // Vorher: Leerzustands-Markup ohne Rolle, ohne Ausweg - und als Erklaerung
    // der rohe `err.message`. Der ist bei allen Routen das unlokalisierte
    // englische „Internal server error." und hatte in einer uebersetzten
    // Oberflaeche nichts zu suchen. `mountLoadError` zeigt stattdessen den
    // sprachneutralen Statuscode und erzwingt den Wiederholen-CTA.
    container.replaceChildren();
    container.insertAdjacentHTML('beforeend',
      '<section class="housekeeping-page app-page app-page--dashboard app-page--columns" data-composition="dashboard"></section>');
    mountLoadError(container.querySelector('.housekeeping-page'), {
      title: t('housekeeping.loadError'),
      description: t('common.loadErrorDescription'),
      error: err,
      retryLabel: t('common.retry'),
      onRetry: () => render(container, { signal }),
    });
  }
}

// Nur fuer die Tests (test-housekeeping-ui.js, test-housekeeping-editvisit.js):
// die Seite laeuft dort ohne DOM.
export const __test = {
  amountsHidden, visitTimeText, visitRowHtml, visitWorkDetailsHtml,
  // R24 (G2-Haushaltshilfe-P3-1): Bereich als Auswahl der vorhandenen.
  knownAreas, areaDatalistHtml,
  describeDeepLinkError,
  openVisitFromDeepLink,
  loadData,
  renderReports,
  renderStaffVisitLog,
  showReportMonth,
  stepReportMonth,
  shiftMonth,
  visitMenuHtml,
  visitPaymentMeta,
  // #1265 P6 (test-module-readonly-ui.js): die Nur-lesen-Regel am erzeugten
  // Markup, an den Einstiegen und am Riegel.
  readOnly,
  readOnlyLatch,
  READ_SAFE_CONTROLS,
  renderShell,
  renderDashboard,
  renderWorkerSummary,
  renderTasks,
  openTaskCreateModal,
  completeTask,
  reportMonthNavHtml,
  syncReportPeriod,
  placeReportPeriod,
  REPORT_PERIOD_HEAD_QUERY,
  renderStaff,
  receiptFieldHtml,
  openVisitEditModal,
  openVisitReportModal,
  openTaskEditModal,
  deleteTask,
  focusTaskRowAfterDelete,
  openStaffModal,
  openStaffReadModal,
  toggleSession,
  createTask,
  payVisit,
  unpayVisit,
  state: () => state,
};
