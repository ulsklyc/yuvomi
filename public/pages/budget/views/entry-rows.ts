/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { html, nothing } from 'lit-html';
import { directive } from 'lit-html/directive.js';
import { t, formatDayMonth } from '/i18n.js';
import { ElementAttributes, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { categoryPaint } from '/utils/budget-category-colors.ts';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import { state } from '../state.ts';
import { readOnly } from '../read-only.ts';
import { categoryColors, expenseCategories, subcategoryLabel, categoryLabel } from '../categories.ts';
import { accountCurrency, accountName } from '../accounts.ts';
import { isForecastMonth, amountByRole, formatEntryDate, isUpcomingEntry } from '../format.ts';
import { optionalAttr } from '../attrs.ts';
import type { BudgetEntry } from '../types.ts';

/** Die Buchungszeilen selbst - einmal gebaut, von Liste und Gruppen benutzt. */
/**
 * Farbe und Textur des Punkts einer Ausgabe (R22, D9): die Farbe der Kategorie
 * aus derselben Zuordnung wie Balken, Ring und Plan (utils/budget-category-colors.ts).
 * Schraffierte Serien (Tritanopie-Zweitkanal) stehen als Ring mit Kern - ein
 * 8px-Punkt traegt keine Schraffur. Liefert eine Funktion, damit die Zuordnung
 * je Liste einmal entsteht, nicht je Zeile.
 * @returns {(category: string) => string} Attribute fuer den Punkt
 */
export function entryPaint(): (category: string) => ReturnType<typeof paintAttrs> {
  const index = categoryColors(state.summary?.byCategory);
  const catalog = (expenseCategories() as unknown as Array<{ key: string }>).map((c) => c.key);
  return (category: string) => {
    const { color, texture } = categoryPaint(index, category, catalog);
    return paintAttrs(color || '', texture || '');
  };
}

class PaintAttributes extends ElementAttributes {
  override render(_color: string, _texture: string): unknown {
    return nothing;
  }

  protected attributes([color, texture]: unknown[]) {
    // Ohne Farbe kein Attribut, auch keine Textur (wie zuvor der leere String).
    return {
      style: color ? `--entry-color:${color}` : null,
      'data-texture': color && texture ? String(texture) : null,
    };
  }
}

/** Farbe und Textur des Punkts als Attribute (`<div ${paintAttrs(color, texture)}>`); leer setzt nichts. */
export const paintAttrs = directive(PaintAttributes);


export function entryRows(list: BudgetEntry[], { fullDate = false, rowClass = '' }: { fullDate?: boolean; rowClass?: string } = {}): Markup[] {
  const ro = readOnly();
  // In einem Prognose-Monat liegt JEDE Zeile nach heute - dort sagt es der
  // Titel der Bilanz, und ein Symbol in jeder Metazeile waere Wiederholung.
  const markUpcoming = !isForecastMonth(state.month);
  const paint = entryPaint();
  return list.map((e) => {
    const isIncome  = e.amount > 0;
    const isTransfer = Boolean(e.transfer_entry_id);
    const amtClass  = isTransfer ? 'budget-entry__amount--transfer' : isIncome ? 'budget-entry__amount--income' : 'budget-entry__amount--expenses';
    const indClass  = isTransfer ? 'budget-entry__indicator--transfer' : isIncome ? 'budget-entry__indicator--income' : 'budget-entry__indicator--expenses';
    const indPaint  = isTransfer || isIncome ? paintAttrs('', '') : paint(e.category);
    // Rolle `flow`: eine einzelne Kontobewegung trägt immer ein Vorzeichen, und
    // das Vorzeichen kommt aus dem Zahlformat (signDisplay), nicht aus einem
    // vorangestellten '+' - sonst steht es in RTL-Locales auf der falschen Seite.
    const amountText = amountByRole(e.amount, 'flow', { currency: accountCurrency(e.account_id) }).text;
    /* DER MONAT STEHT ÜBER DER LISTE, NICHT IN JEDER ZEILE.
     *
     * Die Liste ist per Konstruktion EIN Monat - loadMonth() holt
     * sie, der Monatsschritter im Kopf benennt ihn, und der CSV-Link daneben
     * trägt denselben Monat als Parameter. „19.08.2026" wiederholte ihn 23 Mal
     * und das Jahr dazu; „19.08." sagt in der Zeile dasselbe.
     *
     * Über `formatDayMonth` und nicht per slice - Reihenfolge und Trennzeichen
     * hängen an der Datumsformat-Präferenz (dmy, mdy, ymd), ein abgeschnittener
     * String hätte sie in drei von sieben Formaten verdreht. Dieselbe Funktion,
     * aus demselben Grund, wie in der Aufgabenzeile.
     *
     * `formatEntryDate` bleibt, wie es ist: die Darlehensraten weiter unten
     * stehen in KEINER Monatsansicht, dort trägt die Zeile das volle Datum. */
    const date      = fullDate ? formatEntryDate(e.date) : formatDayMonth(e.date);
    const recurTag  = e.is_recurring
      ? html` <span class="budget-recur-mark" role="img" aria-label="${t('budget.recurringLabel')}"><i data-lucide="repeat" class="icon-sm" aria-hidden="true"></i></span>${e.recurrence_virtual ? ' ' + t('budget.virtualBudgetBadge') : ''}`
      : (e.recurrence_parent_id ? html` <span class="budget-recur-mark" role="img" aria-label="${t('budget.recurringInstanceLabel')}"><i data-lucide="corner-down-left" class="icon-sm" aria-hidden="true"></i></span>` : nothing);
    /* DIE UNTERKATEGORIE STEHT IN DER DETAILFLÄCHE.
     *
     * Sie war das vierte Element einer Zeile, die bei 390px 156px Textspalte
     * hat - gemessen brach die Metazeile damit in JEDER der 14 geprüften
     * Zeilen um, fünf bis acht Mal („Wohnen / Zuhause · Strom / Wasser / Gas ·
     * Gemeinsames Girokonto" allein sind 123px Höhe). Die Kategorie ist die
     * Achse, nach der das Balkendiagramm über der Liste den Monat aufteilt;
     * die Unterkategorie verfeinert sie und wird beim Öffnen der Buchung
     * gezeigt und geändert. */
    const categoryMeta = state.categoryFilter != null
      ? (e.details_hidden || !e.subcategory ? '' : subcategoryLabel(e.subcategory))
      : categoryLabel(e.category);
    const categoryMetaText = categoryMeta ? ` · ${categoryMeta}` : '';
    const acctName = accountName(e.account_id);
    /* Das Trennzeichen gehört IN den Span, nicht davor: das Konto fällt unter
     * 480px Containerbreite weg (budget.css), und ein Separator davor bliebe
     * als „·" am Zeilenende stehen. */
    const acctMeta = acctName
      ? html`<span class="budget-entry__account"> · <i data-lucide="wallet" class="icon-sm" aria-hidden="true"></i>${acctName}</span>`
      : nothing;
    // Im personal-Modus geteilte Einträge klar als Haushalts-Topf kennzeichnen (#476/#505).
    const sharedBadge = (state.budgetMode === 'personal' && e.visibility === 'shared')
      ? html` <span class="budget-badge budget-badge--shared">${t('budget.householdBadge')}</span>`
      : nothing;
    // Fremde Buchung, die nur ihren Betrag teilt (#659). Die Zeile bleibt
    // stehen, damit die Summe der Liste den Kontostand ergibt - ohne sie fehlte
    // im Saldo ein Betrag, den nichts erklaert. Was fehlt, ist der Zweck, und
    // das sagt die Zeile auch: ein Platzhalter statt eines geleerten Titels,
    // sonst laese sich die Maske als Datenfehler.
    const masked = !!e.details_hidden;
    const maskedBadge = masked
      ? html` <span class="budget-badge budget-badge--masked">${t('budget.amountOnlyBadge')}</span>`
      : nothing;
    const displayTitle = masked ? t('budget.maskedEntryTitle') : e.title;
    const partnerAccount = e.transfer_account_id ?? state.entries.find(row => row.id === e.transfer_entry_id)?.account_id;
    const sourceName = accountName(isIncome ? partnerAccount : e.account_id);
    const targetName = accountName(isIncome ? e.account_id : partnerAccount);
    const transferMark = isTransfer ? html` <span class="budget-badge budget-badge--transfer"><i data-lucide="arrow-left-right" class="icon-sm" aria-hidden="true"></i>${t('budget.typeTransfer')}</span>` : nothing;
    const transferRoute = isTransfer && !masked && sourceName && targetName
      ? html` · <span class="budget-transfer-route"><bdi>${sourceName}</bdi> <span class="budget-transfer-route__arrow" aria-hidden="true">→</span> <bdi>${targetName}</bdi></span>` : nothing;
    // Beleg-Marke (#583): zeigt an, dass zu dieser Buchung ein Nachweis liegt.
    // Zählt bewusst nicht mit - die Zahl beantwortet keine Frage, die man vor
    // dem Öffnen der Buchung hat.
    const receiptCount = masked ? 0 : (e.attachments?.length ?? 0);
    const receiptMark = receiptCount
      ? html` <span class="budget-recur-mark" role="img" aria-label="${t('budget.receiptsAttachedLabel', { count: receiptCount })}"><i data-lucide="paperclip" class="icon-sm" aria-hidden="true"></i></span>`
      : nothing;

    // Erwartete Buchung (#637): sichtbar, aber erkennbar noch nicht passiert -
    // sie zaehlt in keiner Summe mit, und das muss die Zeile sagen, sonst wirkt
    // die Monatsuebersicht falsch.
    const pending = !!e.is_pending;
    /* NOCH NICHT PASSIERT (Critique 2026-09-25): eine gebuchte Zeile mit einem
     * Datum nach heute - meist eine Serie, die der Server fuer den Monat schon
     * angelegt hat. Sie zaehlt in den Summen (anders als eine erwartete
     * Buchung), ist aber keine Tatsache. Der Punkt wird zum Ring, und im
     * laufenden Monat sagt ein Symbol mit Namen, was der Ring bedeutet. */
    const upcoming = isUpcomingEntry(e);
    const upcomingMark = upcoming && markUpcoming
      ? html` <span class="budget-recur-mark" role="img" aria-label="${t('budget.upcomingLabel')}"><i data-lucide="calendar-clock" class="icon-sm" aria-hidden="true"></i></span>`
      : nothing;
    const pendingBadge = pending
      ? html` <span class="budget-badge budget-badge--pending">${t('budget.pendingBadge')}</span>`
      : nothing;
    // Das Verbuchen ist die Handlung, „erwartet" der Zustand: bei `budget:
    // read` geht der Knopf, die Plakette daneben bleibt und sagt es weiter.
    /* ERWARTETE ABO-ZAHLUNG EINES FOLGEMONATS (#1844). Der Server rechnet sie
     * beim Lesen aus dem Rhythmus des Abos und schickt sie ohne id: es gibt
     * keine Buchung. Sie ist derselbe ZUSTAND wie eine erwartete Buchung
     * (#637) und traegt deshalb dieselbe Plakette und denselben schraffierten
     * Punkt - eine zweite Optik fuer "erwartet" waere eine zweite Aussage.
     * Was fehlt, ist die Handlung: verbucht wird im Abo ("Als verlaengert
     * markieren"), also fuehrt die Zeile dorthin, statt einen Dialog zu
     * oeffnen, in dem sich nichts aendern liesse. */
    const fromSubscription = e.expected === true && e.subscription_id != null;
    const confirmBtn = pending && !ro && !fromSubscription
      ? html`<button class="row-action" data-action="confirm" data-id="${e.id}" aria-label="${t('budget.confirmAction')}: ${e.title}">
          <i data-lucide="check" class="icon-md" aria-hidden="true"></i>
        </button>`
      : nothing;

    /* Tastatur- und Screenreader-Zugang zur Edit-Flaeche haengt am TITEL-
     * Button, nicht an der Zeile: role=button auf der Zeile machte Loeschen/
     * Bestaetigen zu verschachtelten Interaktiven (axe nested-interactive) -
     * die Zeile als EIN Widget verdeckt ihre inneren Buttons. Die Zeile
     * bleibt Maus-Klickflaeche (data-id + Delegation am #budget-list).
     * Eine maskierte Zeile ist keine Bedienflaeche: es gibt nichts zu oeffnen
     * (der Server liefert die Felder gar nicht erst mit) - sie bekommt weder
     * data-id noch einen Titel-Button, ihr sichtbarer Text traegt alles.
     *
     * Bei `budget: read` bleibt die Zeile ein Knopf, oeffnet aber die
     * LESEANSICHT (openBudgetModal verzweigt, P1-Muster). Deshalb verspricht
     * sein Name dort kein „bearbeiten": Titel und Betrag, nichts weiter. */
    const rowInteraction = masked ? optionalAttr('', '')
      : fromSubscription ? optionalAttr('data-open-subscription', String(Number(e.subscription_id)))
        : optionalAttr('data-id', String(e.id));
    // Seit R24 (E1) oeffnet der Tipp auch mit Schreibrecht das Leseblatt -
    // der Name verspricht deshalb in keinem Fall mehr "bearbeiten".
    const titleAction = fromSubscription
      ? `${t('budget.expectedSubscriptionOpen')}: `
      : '';
    const titleLabel = `${titleAction}${isTransfer ? `${t('budget.typeTransfer')}, ` : ''}${e.title}, ${amountText}`;
    const titleCell = masked
      ? html`<div class="list-row__name budget-entry__title">${displayTitle}${sharedBadge}${maskedBadge}${pendingBadge}${transferMark}</div>`
      : html`<button class="list-row__name budget-entry__title" type="button"
           aria-label="${titleLabel}">${displayTitle}${sharedBadge}${maskedBadge}${pendingBadge}${transferMark}</button>`;
    // ZUSTAENDIGE (#1057) als Avatar-Stapel in der Metazeile - dieselbe Sprache,
    // die Kalender und Aufgaben fuer "wer gehoert dazu" schon sprechen. Bei
    // einer maskierten Buchung faellt er weg: deren Zweck bleibt verborgen, und
    // wer sich darum kuemmert, gehoert dazu (#659).
    const responsibleMark = (!masked && (e.responsible_users?.length))
      ? html` · <button type="button" class="budget-responsible-chip" data-responsible="${e.responsible_users[0].id}"
             aria-label="${t('budget.responsibleFilterTo', { name: e.responsible_users[0].display_name ?? '' })}"
           >${foreign(renderAvatarStack(e.responsible_users, { size: 16, maxVisible: 3 }))}</button>`
      : nothing;
    // EINE ZEILENBEDIENUNG (R14 P8, A5 P2-6): die Zeile oeffnet die Buchung,
    // Loeschen steht in deren Blatt (#bm-delete) - an der Zeile bleibt nur die
    // Folgeaktion „Verbuchen". Der dauerhafte Papierkorb neben dem Betrag war
    // eine von drei Bedienungen im Modul und kappte den Titel.
    /* KEIN MEHR-KNOPF AN DER BUCHUNG (R22, D9 geprueft): die Zeile hat keine
     * zweite Handlung - sie oeffnet, Loeschen steht im Blatt (R14 P8). Ein
     * Mehr-Knopf nur fuer "Loeschen" kostete mobil 34px Textspalte, und die
     * Metazeile brach in 6 von 9 sichtbaren Zeilen um (390px, gemessen). D10
     * verlangt "hoechstens EINE Handlung, dann Mehr" - nicht einen leeren Mehr. */
    const rowActions = (masked || ro) ? nothing : html`
          ${confirmBtn}`;

    return html`
      <div class="list-row budget-entry${pending ? ' budget-entry--pending' : ''}${upcoming ? ' budget-entry--upcoming' : ''}${masked ? ' budget-entry--masked' : ''}${rowClass ? ` ${rowClass}` : ''}" ${rowInteraction}>
        <div class="budget-entry__indicator ${indClass}" ${indPaint}></div>
        <div class="list-row__main">
          ${titleCell}
          ${/* DIE ZEICHEN STEHEN AM DATUM (R21 S9b, Critique a4). Am Ende der
               Metazeile brach bei 390px die Zeile vor dem Symbol um, und das
               Wiederkehr-Zeichen stand allein in Zeile 3 (Krankenversicherung).
               Ein geschuetztes Leerzeichen hilft nicht: Chrome bricht vor
               jedem atomaren Inline-Element. Neben dem kurzen Datum steht es
               immer in der ersten Zeile und sagt, wann und wie oft. */ nothing}
          <div class="list-row__meta budget-entry__meta">${date}${upcomingMark}${recurTag}${receiptMark}${categoryMetaText}${isTransfer ? transferRoute : acctMeta}${responsibleMark}</div>
        </div>
        <div class="budget-entry__amount ${amtClass}">${amountText}</div>
        <div class="list-row__actions">${rowActions}
        </div>
      </div>
    `;
  });
}
