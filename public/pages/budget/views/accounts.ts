/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { metricGlanceHtml } from '/utils/metric-glance.ts';
import { emptyStateHTML } from '/utils/empty-state.ts';
import { state, budgetMod, budgetHooks } from '../state.ts';
import { readOnly } from '../read-only.ts';
import { ACCOUNT_TYPE_ICONS, accountCurrency, accountAccent, accountTypeLabel, groupAccountsByType } from '../accounts.ts';
import { GROUP_ACCOUNT_TYPE_KEY } from '../constants.ts';
import { amountByRole, formatAmount } from '../format.ts';
import { openAccountModal, openAccountReadView } from '../dialogs/account.ts';
import type { BudgetAccount } from '../types.ts';

/**
 * Ton des Kontostands (D8): `negative` nur, wo ein Minus eine Handlung
 * verlangt - ein Konto im Minus, eine Kreditkarte ueber ihrem Rahmen. Die
 * Kreditkarte im ueblichen Minus steht in Textfarbe (`neutral`).
 * @param {{type?: string, current_balance: number, available_limit?: number|null}} a
 * @returns {string}
 */
function accountBalanceClass(a: BudgetAccount): string {
  if (a.type === 'credit') {
    return a.available_limit != null && Number(a.available_limit) < 0
      ? 'budget-account__balance--negative' : 'budget-account__balance--neutral';
  }
  return a.current_balance! >= 0 ? 'budget-account__balance--positive' : 'budget-account__balance--negative';
}

export function renderAccountsPage(): Markup {
  // Bei `budget: read` bleiben Saldo, Nettovermoegen, Archiv-Umschalter und der
  // Kontoauszug (Drilldown) - alles Lesen. Anlegen und Bearbeiten gehen.
  const ro = readOnly();
  const all = state.accounts ?? [];
  const hasArchived = all.some((a) => a.archived);
  const visible = all.filter((a) => state.accountsShowArchived || !a.archived);
  // Rolle `balance`: das Vorzeichen steckt in der Zahl. Nebenbei behebt die
  // Rollenlogik, dass ein Nettovermögen von exakt 0 vorher als Erfolg grün
  // erschien - null Vermögen ist keine gute Nachricht, sondern gar keine.
  const netWorth = amountByRole(state.netWorth ?? 0, 'balance', { block: 'metric-card' } as any);
  // EIN STAND IST KEINE NACHRICHT (R18, budget.css `.budget-account__balance`):
  // das Nettovermoegen steht in Textfarbe, nur ein Minus traegt Rot.
  const netWorthTone = Number(state.netWorth) < 0 ? 'negative' : 'neutral';
  // KONTEN IN MEHREREN WAEHRUNGEN (#2302). Mit Kursen ist die Summe eine
  // Naeherung in der Budget-Waehrung: "≈" vor der Zahl, das Kursdatum
  // darunter. Fehlt ein Kurs, steht die Summe je Waehrung da - eine
  // Rohsumme aus Dollar und Euro waere eine falsche Zahl.
  const parts = state.netWorth == null ? state.netWorthInfo.byCurrency : [];
  const approx = state.netWorth != null && state.netWorthInfo.approx;
  const netWorthText = parts.length
    ? parts.map((p) => formatAmount(p.amount, p.currency)).join(' · ')
    : `${approx ? '≈ ' : ''}${netWorth.text}`;
  const netWorthNote = parts.length
    ? t('budget.netWorthPerCurrencyNote')
    : (approx && state.netWorthInfo.ratesAt ? t('budget.netWorthApproxNote', { date: dateText(state.netWorthInfo.ratesAt, { year: true }) }) : '');

  const groupToggle = all.length ? html`
      <button class="budget-accounts__toggle" id="budget-group-account-type" type="button" aria-pressed="${state.groupAccountsByType}">
        <i data-lucide="layers" class="icon-sm" aria-hidden="true"></i>
        ${t('budget.accountViewGroupByType')}
      </button>` : nothing;

  const archiveToggle = hasArchived ? html`
      <button class="budget-accounts__toggle" id="budget-toggle-archived" type="button" aria-pressed="${state.accountsShowArchived}">
        <i data-lucide="${state.accountsShowArchived ? 'eye-off' : 'archive'}" class="icon-sm" aria-hidden="true"></i>
        ${state.accountsShowArchived ? t('budget.hideArchivedAccounts') : t('budget.showArchivedAccounts')}
      </button>` : nothing;

  // Kopfleiste = Aktionen, Kennzahl = Karte in der geteilten Kennzahl-Zeile.
  // Vorher stand das Nettovermögen als Label-plus-Wert direkt im Kopf und war
  // damit die vierte Kartenbauart des Moduls (Critique 2026-07-30, P0).
  // Der Titel ist ein <h2> fuer die Gliederung, aber UNSICHTBAR: sichtbar
  // wiederholte er nur den gewaehlten Tab „Konten" - als 12px-Versal-Label
  // zugleich die zweite Ueberschriftsgrammatik des Moduls (Critique 2026-09-25).
  // Angelegt wird ueber den Kopfknopf (TAB_CAPS.accounts.add) - ein zweiter,
  // dauerhafter „Konto hinzufuegen"-Knopf hier war ein zweiter Weg fuer dieselbe
  // Handlung. Nur der Leerzustand traegt ihn noch, als Aufforderung (CTA).
  // Ohne Umschalter bleibt keine sichtbare Aktion - die Kopfleiste faellt dann
  // weg, sonst stuende ihr Abstand als 16px-Luecke ueber der Kennzahl. Der
  // Gruppierungs-Umschalter steht bei vorhandenen Konten immer im Kopf.
  const title = html`<h2 class="panel-head__title sr-only">${t('budget.accountsTab')}</h2>`;
  const header = html`
    ${(groupToggle !== nothing || archiveToggle !== nothing) ? html`<div class="panel-head">
      ${title}
      <div class="panel-head__actions">${groupToggle}${archiveToggle}</div>
    </div>` : title}
    `;
  // DAS NETTOVERMOEGEN IST EINE KARTE OBEN, IN JEDER BREITE (R24, E2; Critique
  // G4-Budget-P2-3). Seit R17 (E14) stand es als einsame Leistenkarte neben
  // den Konten, darunter 680px leer; die Kurzzeile darueber trug mobil
  // dieselbe Zahl. Jetzt ist es EINE Aussage: die Kurzzeile ueber den Konten
  // (`metricGlanceHtml({ everywhere })`), am Desktop wie am Telefon, die Konten
  // darunter auf dem Lesemass, keine Seitenspalte. Bei Konten in mehreren
  // Waehrungen ohne Kurs steht die Summe je Waehrung in der Zeile.
  const glance = metricGlanceHtml({
    label: t('budget.netWorth'),
    value: netWorthText,
    tone: netWorthTone,
    flows: netWorthNote ? [{ label: netWorthNote }] : [],
    lead: true,
    everywhere: true,
  });

  if (!all.length) {
    return html`
      <div class="budget-tab-panel page-scrollport budget-tab-panel--accounts" data-scroll-port="budget">
        ${header}
        <div class="budget-accounts">
        ${foreign(glance)}
        ${foreign(emptyStateHTML({
    icon: 'wallet',
    title: t('budget.accountsEmptyTitle'),
    description: ro ? '' : t('budget.accountsEmptyDescription'),
    action: ro ? null : { tone: 'secondary', label: t('budget.addAccount'), icon: 'plus', attrs: { id: 'budget-add-account-empty' } },
  }))}
        </div>
      </div>`;
  }

  const cards = visible.map((a) => {
    // DIE KREDITKARTE IST KEIN KONTO IM MINUS (Critique R21, D8). Ihr Saldo ist
    // ihrer Natur nach negativ - die offene Rechnung -, und er stand dauerhaft
    // rot. Rot traegt sie erst, wenn der gepflegte Rahmen ueberschritten ist
    // (`available_limit` unter null); jedes andere Konto im Minus bleibt rot.
    const balClass = accountBalanceClass(a);
    const icon = ACCOUNT_TYPE_ICONS[a.type as keyof typeof ACCOUNT_TYPE_ICONS] || ACCOUNT_TYPE_ICONS.other;
    const archivedBadge = a.archived
      ? html`<span class="budget-account__badge">${t('budget.archivedBadge')}</span>`
      : nothing;
    // Zweite Zeile nur, wenn eine Kreditkarte auch etwas zu sagen hat: Bank als
    // Herausgeber, verfügbarer Rahmen nur bei gepflegtem Limit.
    const creditMeta = a.type === 'credit' && (a.credit_bank || a.available_limit != null)
      ? html`<span class="budget-account__meta">${[
          a.credit_bank ? a.credit_bank : '',
          a.available_limit != null ? `${t('budget.availableLimitShort')} ${formatAmount(a.available_limit, accountCurrency(a.id))}` : '',
        ].filter(Boolean).join(' · ')}</span>`
      : nothing;
    return html`
      <div class="budget-account ${a.archived ? 'budget-account--archived' : ''}" style="--account-accent:${accountAccent(a.color)}">
        ${/* NAME AUS DEM INHALT, DIE HANDLUNG ALS NACHSATZ (R20, WCAG 2.5.3):
              das `aria-label` nannte Typ und Startsaldo nicht, die die Zeile
              zeigt. Jetzt liest sie Name, Typ, Saldo und Start, dann
              „Buchungen anzeigen". */ nothing}
        <button class="budget-account__main" type="button" data-drill="${a.id}">
          <span class="budget-account__icon budget-tile"><i data-lucide="${icon}" class="icon-md" aria-hidden="true"></i></span>
          <span class="budget-account__body">
            <span class="budget-account__name"><span class="budget-account__name-text">${a.name}</span>${archivedBadge}</span>
            ${/* DER STARTSALDO STEHT NICHT IN DER ZEILE (Critique R24
                  G4-Budget-P3-1): "Start: 2.480,00 €" in jeder Zeile war
                  Rauschen neben dem Stand, und mobil brachen die Namen daneben.
                  Er steht im Kontoauszug (Kopf der gefilterten Liste) und im
                  Konto-Dialog. */ nothing}
            <span class="budget-account__type">${accountTypeLabel(a.type)}</span>
            ${creditMeta}
          </span>
          <span class="budget-account__figures">
            <span class="budget-account__balance ${balClass}">${formatAmount(a.current_balance!, accountCurrency(a.id))}</span>
          </span>
        </button>
        ${/* EIN OEFFNEN-WEG (D6): der Zeilentipp oeffnet das Leseblatt des
              Kontos (S10-F3), von dort "Buchungen anzeigen"; bearbeitet wird
              im Blatt oder ueber den Eintrag im Mehr-Knopf statt eines zweiten
              Stifts am Zeilenende. */ nothing}
        ${ro ? nothing : html`<div class="row-actions budget-account__actions">${foreign(rowMenuHtml({
          id: `budget-account-menu-${a.id}`,
          label: t('common.moreActionsNamed', { name: a.name }),
          items: [{ action: 'account-edit', icon: 'pencil', label: t('common.edit'), attrs: { 'data-edit': a.id } }],
        }))}</div>`}
      </div>`;
  });

  // Grouped by type (#3320) the same cards stand under their type heading;
  // ungrouped they stay one list in server order, as before.
  const cardById = new Map(visible.map((account, index) => [account.id, cards[index]]));
  const sections = state.groupAccountsByType
    ? groupAccountsByType(visible).map((group) => html`
        <section class="budget-accounts__group">
          <h3 class="u-section-title u-compact budget-accounts__group-title">${accountTypeLabel(group.type)}</h3>
          <div class="budget-accounts__list">${group.accounts.map((account) => cardById.get(account.id))}</div>
        </section>`)
    : html`<div class="budget-accounts__list">${cards}</div>`;

  return html`
    <div class="budget-tab-panel page-scrollport budget-tab-panel--accounts" data-scroll-port="budget">
      ${header}
      <div class="budget-accounts">
        ${foreign(glance)}
        ${sections}
      </div>
    </div>`;
}

export function wireAccountsPage() {
  budgetMod._container!.querySelector('#budget-add-account-empty')?.addEventListener('click', () => openAccountModal());
  budgetMod._container!.querySelector('#budget-group-account-type')?.addEventListener('click', () => {
    state.groupAccountsByType = !state.groupAccountsByType;
    try { localStorage.setItem(GROUP_ACCOUNT_TYPE_KEY, state.groupAccountsByType ? '1' : '0'); } catch { /* Private-Mode: nur diese Sitzung */ }
    budgetHooks.renderBody!();
  });
  budgetMod._container!.querySelector('#budget-toggle-archived')?.addEventListener('click', () => {
    state.accountsShowArchived = !state.accountsShowArchived;
    budgetHooks.renderBody!();
  });
  // Zeilen-Klick öffnet das Leseblatt des Kontos (S10-F3), von dort fuehrt
  // "Buchungen anzeigen" in den Kontoauszug; bearbeitet wird im Blatt oder im Mehr-Knopf.
  budgetMod._container!.querySelectorAll<HTMLElement>('.budget-account__main[data-drill]').forEach((el) => {
    el.addEventListener('click', () => {
      const account = (state.accounts ?? []).find((a) => a.id === parseInt(el.dataset.drill!, 10));
      if (account) openAccountReadView(account);
    });
  });
  budgetMod._container!.querySelectorAll<HTMLElement>('.budget-account [data-edit]').forEach((el) => {
    el.addEventListener('click', () => {
      const account = state.accounts.find((a) => a.id === parseInt(el.dataset.edit!, 10));
      if (account) openAccountModal(account);
    });
  });
}
