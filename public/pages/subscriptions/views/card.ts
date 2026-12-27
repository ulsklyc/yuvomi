/**
 * The subscription card with its swipe actions, and the empty state.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { foreign, imageSource } from '/utils/lit-draw.ts';
import { emptyStateHTML, searchEmptyHTML } from '/utils/empty-state.ts';
import { dateText } from '/utils/date-format.ts';
import { wireSwipeRows } from '/utils/swipe-row.ts';
import { rowActionHtml, rowMenuHtml } from '/utils/row-action.ts';
import { state } from '../state.ts';
import type { Subscription } from '../types.ts';
import { SUBSCRIPTION_COLOR_DEFAULT, money, readOnly, rowCategoryLabel } from '../common.ts';
import { cycleLabel, daysUntil, dueLabel, endInfoLabel, isCompleted, reminderDiffers, statusMeta } from '../dates.ts';
import { activeFilters, hasActiveFilters } from '../filters.ts';
import { deleteSubscription, renewSubscription } from '../actions.ts';

export function renderCard(subscription: Subscription) {
  const brandColor = subscription.brand_color || subscription.category_color || SUBSCRIPTION_COLOR_DEFAULT;
  const status = statusMeta(subscription);
  const endInfo = endInfoLabel(subscription);
  // BEI `budget: read` OEFFNET DER ZEILENKOERPER DIE LESEANSICHT statt des
  // Bearbeitens (`view` statt `edit`, P1-Muster) und sagt kein „Bearbeiten"
  // mehr an. Verlaengern und Loeschen daneben schreiben und fallen weg, die
  // Wischflaechen mit ihnen, weil die Geste nicht verdrahtet wird.
  const ro = readOnly();
  // KOMPAKT IN DER GRAMMATIK DER BUCHUNGSZEILE (Critique 2026-09-25): mobil war
  // eine Abo-Zeile 173px hoch - Name, Beschreibung, Status-Pille, fuenf
  // Metaangaben mit je einem Symbol, darunter Betrag UND „39,00 € pro Monat".
  // Jetzt: eine Titelzeile (Name, dahinter leise die Beschreibung), eine
  // Metazeile, rechts der Betrag. Was sich wiederholte, faellt:
  // - „Aktiv" ist der Normalfall der Liste und stand an jeder Zeile; die Pille
  //   bleibt dort, wo sie etwas unterscheidet (pausiert, abgeschlossen).
  // - Der Monatswert steht nur, wenn er vom Betrag abweicht (anderer Zyklus,
  //   Fremdwaehrung) oder nicht umgerechnet werden konnte.
  // - Nur Faelligkeit und Erinnerung tragen ein Symbol; Zyklus und Zahlungsart
  //   sind Woerter, die sich selbst erklaeren.
  // - In einer schmalen Liste (Telefon) bleiben Faelligkeit, Zyklus und Ende;
  //   Zahlungsart und Erinnerung (`__meta-extra`) stehen in der Detailansicht,
  //   die der Tap auf die Zeile oeffnet. Ziel war <=100px je Zeile.
  const baseCurrency = state.summary?.base_currency || state.settings.base_currency;
  const sameAsMonthly = subscription.billing_cycle === 'monthly'
    && Number(subscription.cycle_interval || 1) === 1
    && subscription.currency === baseCurrency;
  const converted = subscription.monthly_base === null
    ? t('subscriptions.conversionUnavailable')
    : (sameAsMonthly ? '' : t('subscriptions.monthlyEquivalent', { amount: money(subscription.monthly_base) }));
  // EIN ABGESCHLOSSENES ABO HAT KEINE FAELLIGKEIT (#2009). Sein Datum ist das
  // der Zahlung, die nach dem Abschluss kaeme - es zaehlt erst wieder, wenn das
  // Abo reaktiviert wird, und der Dialog bietet es dann an. Auf der Karte stand
  // es als „in 30 Tagen"; die Ende-Zeile sagt stattdessen „Abgeschlossen am".
  //
  // Es hat auch keine naechste ZAHLUNG und keine Erinnerung (#2011): der Server
  // lehnt "Bezahlt" ab, syncReminder hat die Erinnerung entfernt. Knopf,
  // Wischgeste und Erinnerungs-Chip fallen deshalb weg, statt eine Handlung
  // und einen Termin anzubieten, die es nicht gibt.
  const completed = isCompleted(subscription);
  const overdue = !completed && daysUntil(subscription.next_payment_date) < 0;
  const canRenew = !ro && !completed;
  return html`
    <div class="swipe-row${ro ? ' swipe-row--static' : ''}" data-swipe-id="${subscription.id}">
      ${canRenew ? html`<div class="swipe-reveal swipe-reveal--done swipe-reveal--leading" aria-hidden="true">
        <i data-lucide="calendar-check" class="icon-md"></i>
        <span>${t('subscriptions.markRenewed')}</span>
      </div>` : nothing}
      ${ro ? nothing : html`<div class="swipe-reveal swipe-reveal--delete swipe-reveal--trailing" aria-hidden="true">
        <i data-lucide="trash-2" class="icon-md"></i>
        <span>${t('common.delete')}</span>
      </div>`}
    <article class="subscription-card ${status.cardClass}"
             data-id="${subscription.id}" style="--subscription-color:${brandColor}">
      <button type="button" class="subscription-card__main list-row__main--interactive"
              data-action="view">
        <span class="subscription-card__brand budget-tile">
          ${subscription.logo_data
            ? html`<img ${imageSource(subscription.logo_data)} alt="">`
            : html`<span>${subscription.name.slice(0, 2).toUpperCase()}</span>`}
        </span>
        <span class="subscription-card__body">
          <span class="subscription-card__title-row">
            <span class="subscription-card__name">${subscription.name}</span>
            <span class="subscription-card__desc">${subscription.description || rowCategoryLabel(subscription)}</span>
            ${status.badgeClass === 'subscription-status--active' ? nothing : html`<span class="subscription-status ${status.badgeClass}">${status.label}</span>`}
          </span>
          <span class="subscription-card__meta">
            ${/* SCHMAL STEHT DIE BESCHREIBUNG IN DER META-ZEILE (R19, Critique
                 2026-10-16): hinter dem Namen blieben ihr bei 390px 40-60px
                 ("Lind...", "Bis zu 6 Ko..."), der Name selbst kuerzte mit
                 ("Microsoft 365 Fa..."). Immer genau eine der beiden Fassungen
                 (subscriptions.css), wie beim Turnus. */ nothing}
            <span class="subscription-card__meta-desc">${subscription.description || rowCategoryLabel(subscription)}</span>
            ${completed ? nothing : html`<span class="subscription-card__due${overdue ? ' subscription-card__due--overdue' : ''}"><i data-lucide="${overdue ? 'triangle-alert' : 'calendar-clock'}" aria-hidden="true"></i><span>${dateText(subscription.next_payment_date)} ·</span> <span>${dueLabel(subscription)}</span></span>`}
            <span class="subscription-card__meta-cycle">${cycleLabel(subscription)}</span>
            ${/* DIE METAZEILE SAGT, WAS DIESES ABO UNTERSCHEIDET (Critique R24
                 G4-Budget-P3-2): Zahlart und "3 Tage vorher" standen in JEDER
                 Zeile - fuenf Angaben, zwei davon ueberall gleich. Die Zahlart
                 steht im Leseblatt; die Erinnerung nur, wo sie vom Standard
                 (3 Tage) abweicht oder aus ist. */ nothing}
            ${completed || !reminderDiffers(subscription) ? nothing : html`<span class="subscription-card__meta-extra"><i data-lucide="${subscription.reminder_enabled === false ? 'bell-off' : 'bell'}" aria-hidden="true"></i>${subscription.reminder_enabled === false ? t('subscriptions.noReminder') : t('subscriptions.reminderMeta', { count: subscription.reminder_days })}</span>`}
            ${subscription.auto_renew && !completed ? html`<span><i data-lucide="refresh-cw" aria-hidden="true"></i>${t('subscriptions.autoRenewLabel')}</span>` : nothing}
            ${/* Aktiv, aber ohne Buchung (#3788): eine Angabe, keine Pille wie bei "pausiert". */ nothing}
            ${subscription.book_expense === false && status.badgeClass === 'subscription-status--active' ? html`<span class="subscription-card__meta-unbooked"><i data-lucide="circle-off" aria-hidden="true"></i>${t('subscriptions.notBooked')}</span>` : nothing}
            ${endInfo ? html`<span><i data-lucide="${endInfo.icon}" aria-hidden="true"></i>${endInfo.text}</span>` : nothing}
            ${/* RUHIG, ABER AUCH AM TELEFON (Entscheidung zu #1277): das Konto
                 ist archiviert, das Abo bucht ohne Konto. Eine Metaangabe wie
                 die anderen, kein Warnton - nichts ist kaputt, es fehlt nur
                 die Zuordnung, bis jemand ein anderes Konto waehlt. */ nothing}
            ${subscription.account_archived && !completed && subscription.book_expense !== false ? html`<span class="subscription-card__meta-account"><i data-lucide="archive" aria-hidden="true"></i>${t('subscriptions.accountArchivedMeta', { name: subscription.account_name || '' })}</span>` : nothing}
          </span>
        </span>
        <span class="subscription-card__cost">
          <strong>${money(subscription.amount, subscription.currency)}</strong>
          ${converted ? html`<span>${converted}</span>` : nothing}
          <span class="subscription-card__cost-cycle">${cycleLabel(subscription)}</span>
        </span>
      </button>
      ${/* DIE ENDZONE WIE IN JEDEM BUDGET-REITER (R22, D9 nach R21-D10):
           [eine Handlung][Mehr-Knopf]. Bis dahin stand am Zeiger nur der
           Kalenderhaken und am Finger ein Wisch-Chevron - Loeschen gab es nur
           per Geste und im Dialog. Der Mehr-Knopf traegt Verlaengern und
           Loeschen sichtbar auf jedem Geraet; der Haken bleibt am Zeiger die
           EINE Handlung davor, am Finger ist er das Wischen zum Zeilenanfang. */ nothing}
      ${ro ? nothing : html`<div class="row-actions subscription-card__actions">
        ${canRenew ? foreign(rowActionHtml({ icon: 'calendar-check', action: 'renew', label: t('subscriptions.markRenewedNamed', { name: subscription.name }) })) : nothing}
        ${foreign(rowMenuHtml({
          id: `subscription-menu-${subscription.id}`,
          label: t('common.moreActionsNamed', { name: subscription.name }),
          className: 'row-action--slim',
          defer: true,
          items: [
            canRenew ? { action: 'renew', icon: 'calendar-check', label: t('subscriptions.markRenewed') } : null,
            { action: 'delete', icon: 'trash-2', label: t('common.delete'), danger: true },
          ],
        }))}
      </div>`}
    </article>
    </div>
  `;
}

/** A swipe direction of wireSwipeRows() (utils/swipe-row.ts). */
type SwipeAction = { reveal: string; flyOut?: boolean; run: (row: HTMLElement) => unknown };
type WireSwipeRows = (listEl: Element, options: { card: string; leading?: SwipeAction; trailing?: SwipeAction }) => void;

/**
 * Die Wischgesten der Abo-Liste. Zuordnung nach dem app-weiten Rang: der
 * Zeilenanfang traegt die primaere positive Aktion (eine Zahlung buchen), das
 * Zeilenende das Destruktive.
 *
 * Beide sind widerrufbar. Die Zahlung federt zurueck, denn die Zeile bleibt;
 * das Loeschen nimmt sie weg, also laeuft seine Flaeche zur vollen Breite
 * (#1804). Der Knopf daneben ruft dieselbe Funktion, damit die Geste keine
 * zweite Schreibweise derselben Arbeit wird.
 */
export function wireSubscriptionSwipe(host: Element) {
  (wireSwipeRows as WireSwipeRows)(host, {
    card: '.subscription-card',
    leading: {
      reveal: '.swipe-reveal--done',
      run: (row: HTMLElement) => {
        const subscription = subscriptionFor(row);
        // Eine abgeschlossene Zeile hat kein Panel am Anfang (#2011); der Wisch
        // dorthin federt zurueck, renewSubscription fragt gar nicht erst.
        if (subscription) renewSubscription(subscription);
      },
    },
    trailing: {
      reveal: '.swipe-reveal--delete',
      flyOut: true,
      run: (row: HTMLElement) => {
        const subscription = subscriptionFor(row);
        return subscription && deleteSubscription(subscription);
      },
    },
  });
}

// Beide Richtungen RUFEN ihre Funktion, statt sie einem Helfer zu uebergeben.
// Der Guard auf Ebene 3 folgt von der Wischrichtung der Aufrufkante zu der
// Funktion, in der der Rueckweg steht - eine als Argument durchgereichte
// Referenz waere fuer ihn keine Kante, und er haette den Rueckweg nicht
// gefunden, obwohl er da ist. Eine Verdrahtung, die ein Guard nicht lesen kann,
// ist eine, die beim naechsten Mal niemand prueft.
function subscriptionFor(row: HTMLElement) {
  return state.subscriptions.find((item) => item.id === Number(row.dataset.swipeId));
}

export function renderEmpty() {
  // „Keine Abos" und „nichts passt zum Filter" sind verschiedene Zustände: der
  // erste braucht eine Anlegen-Aktion, der zweite einen Weg zurück. Die
  // Variante traegt den Unterschied jetzt mit: `no-results` wird als
  // `role="status"` angesagt und fuehrt einen sekundaeren CTA.
  //
  // Seit Critique R23 (Q4) der geteilte Leerzustand der Suche: Suchbegriff und
  // Filter als Chips, "Suche zuruecksetzen" nimmt beides zurueck - dieselbe
  // Form wie in Budget, Kontakten und Notizen statt eines eigenen "Filter"-Satzes.
  if (hasActiveFilters()) {
    return html`${foreign(searchEmptyHTML({
      query: state.query,
      filters: activeFilters().map((filter) => filter.value),
      resetAttrs: { id: 'subscriptions-empty-reset' },
    }))}`;
  }
  // Bei `budget: read` bleibt nur der Titel: Beschreibung und CTA sind die
  // Aufforderung zum Anlegen. Der Filter-Leerzustand oben bleibt ganz - sein
  // Weg zurueck ist ein Filter, kein Schreibweg.
  const ro = readOnly();
  return html`${foreign(emptyStateHTML({
    icon: 'repeat-2',
    title: t('subscriptions.emptyTitle'),
    description: ro ? '' : t('subscriptions.emptyDescription'),
    action: ro ? null : { label: t('subscriptions.add'), attrs: { id: 'subscriptions-empty-add' } },
  }))}`;
}
