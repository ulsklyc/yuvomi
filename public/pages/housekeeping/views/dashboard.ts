/**
 * The dashboard tab: presence, worker summary, the month at a glance.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { t, formatTime } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { metricGlanceHtml } from '/utils/metric-glance.js';
import { initials } from '/utils/initials.js';
import { emptyStateHTML } from '/utils/empty-state.js';
import { state, housekeepingHooks } from '../state.ts';
import { amountsHidden, money, scheduleLabel, formatMonthLabel, chartMoney } from '../common.ts';
import { mayManageWorkers, readOnly } from '../access.ts';
import { loadData } from '../data.ts';
import { toggleSession } from '../session-actions.ts';
import { visitRowHtml, wireVisitRows } from './visit-row.ts';
import type { HousekeepingDashboard } from '../types.ts';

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
function presenceSignHtml(checkedIn: boolean) {
  if (!checkedIn) return '';
  const label = t('dashboard.housekeepingPresent');
  return `
      <span class="housekeeping-check-small housekeeping-check-small--static" role="img" aria-label="${esc(label)}">
        <i data-lucide="log-in" aria-hidden="true"></i>
        <span>${esc(label)}</span>
      </span>`;
}

export function renderWorkerSummary() {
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

export function renderDashboard(content: HTMLElement) {
  content.replaceChildren();
  const data: HousekeepingDashboard = state.dashboard || {};
  if (!state.workers.length) {
    content.insertAdjacentHTML('beforeend', renderWorkerSummary());
    content.querySelector('#housekeeping-create-profile')?.addEventListener('click', () => {
      housekeepingHooks.openStaffModal(null, content, { afterSave: () => renderDashboard(content) });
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
    ] as { label: string; amount: string }[],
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
    (content.closest<HTMLElement>('.housekeeping-page') || document).querySelector<HTMLElement>('.housekeeping-tab[data-tab-id="reports"]')?.click();
  });
  // `if (!readOnly())` statt `return`: die lesende Verdrahtung (Bericht
  // oeffnen) steht dahinter und muss bleiben - dieselbe Form wie in health.js.
  if (!readOnly()) {
    content.querySelectorAll<HTMLElement>('[data-worker-check]').forEach((btn) => {
      btn.addEventListener('click', () => toggleSession(document.querySelector<HTMLElement>('.page-transition') || document.body, btn.dataset.workerCheck));
    });
  }
  wireVisitRows(content, state.recentVisits || [], async () => {
    await loadData();
    if (content.isConnected) renderDashboard(content);
  }, { onEdit: (visit) => housekeepingHooks.openVisitEditModal(visit, content, { onDone: renderDashboard }) });
}
