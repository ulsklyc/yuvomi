/**
 * Redeeming a reward and deciding a pending request.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { openModal, closeModal, captureModalContext, isModalContextCurrent, confirmModal, refocusAfterRender } from '/components/modal.js';
import { offerUndo } from '/utils/ux.js';
import { collapseRow } from '/utils/list-motion.js';
import { isRedeemable } from '/utils/reward-goal.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { isGone } from '/utils/friendly-error.js';
import { state, rewardsHooks } from '../state.ts';
import { rewardsErrorSentence, toast, isAdmin, actingAsDisplay, readOnly, fmtPoints, pointsLabel, balanceOf, content, redeemVerb, enrolledMembers } from '../common.ts';
import { isMoneyRequest } from '../money/format.ts';
import type { ApiErrorLike, Redemption } from '../types.ts';

export async function openRedeemModal(memberId: number | null, presetItemId: number | null = null) {
  // AM TABLETT NICHT: dort ist dies der eine erlaubte Schreibweg, und ob er
  // fuer DIESE Person offen steht, hat `displayMayRedeemFor()` am Knopf schon
  // beantwortet - mit der Antwort des Servers, nicht mit einer zweiten Regel.
  if (!actingAsDisplay() && readOnly()) return;
  const members = enrolledMembers();
  const me = state.overview?.me;
  const defaultMember = memberId ?? (members.some((m) => m.id === me) ? me : members[0]?.id) ?? null;
  const affordable = (state.overview?.catalog || []).filter(isRedeemable);
  if (!affordable.length) { await confirmModal(t('rewards.emptyCatalogMember'), { confirmLabel: t('rewards.gotIt') }); return; }

  const memberSelect = (isAdmin() && members.length > 1)
    ? `<div class="form-group">
         <label class="label" for="rw-redeem-member">${esc(t('rewards.member'))}</label>
         <select class="input" id="rw-redeem-member">
           ${members.map((m) => `<option value="${m.id}" ${m.id === defaultMember ? 'selected' : ''}>${esc(m.display_name)} · ${esc(pointsLabel(m.balance))}</option>`).join('')}
         </select>
       </div>` : `<input type="hidden" id="rw-redeem-member" value="${defaultMember ?? ''}">`;

  const rewardSelect = `
    <div class="form-group">
      <label class="label" for="rw-redeem-item">${esc(t('rewards.reward'))}</label>
      <select class="input" id="rw-redeem-item">
        ${affordable.map((c) => `<option value="${c.id}" data-cost="${c.cost}" ${c.id === presetItemId ? 'selected' : ''}>${esc(c.icon ? `${c.icon} ` : '')}${esc(c.name)} - ${esc(pointsLabel(c.cost))}</option>`).join('')}
      </select>
    </div>`;

  // AM TABLETT STEHT DIE PERSON IM TITEL (#1209). Fuer einen Menschen ist „ich"
  // die Antwort und der Name waere Laerm; am Display sahen der Dialog fuer die
  // eine und der fuer die andere Person identisch aus, und beide oeffnen sich
  // aus derselben Liste heraus (im Browser gesehen). Kein neuer Locale-
  // Schluessel: der Name traegt sich selbst, das Verb steht schon da.
  const titelPerson = actingAsDisplay()
    ? (state.displayPeople ?? []).find((p) => p.id === defaultMember)?.display_name
    : null;
  openModal({
    title: titelPerson ? `${redeemVerb()} · ${titelPerson}` : redeemVerb(),
    content: `
      <form id="rw-redeem-form" novalidate>
        ${memberSelect}
        ${rewardSelect}
        <div class="rw-redeem-summary" id="rw-redeem-summary"></div>
        <div class="form-group">
          <label class="label" for="rw-redeem-note">${esc(t('rewards.noteOptional'))}</label>
          <input class="input" id="rw-redeem-note" maxlength="500" placeholder="${esc(t('rewards.notePlaceholder'))}">
        </div>
        <div id="rw-redeem-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="close-modal">${esc(t('common.cancel'))}</button>
          <button type="submit" class="btn btn--primary" id="rw-redeem-submit">${esc(isAdmin() ? t('rewards.confirmRedeem') : t('rewards.requestAction'))}</button>
        </div>
      </form>`,
    onSave: (panel: HTMLElement) => {
      const memberEl = panel.querySelector('#rw-redeem-member') as HTMLInputElement | HTMLSelectElement;
      const itemEl = panel.querySelector('#rw-redeem-item') as HTMLSelectElement;
      const summary = panel.querySelector('#rw-redeem-summary') as HTMLElement;
      const errEl = panel.querySelector('#rw-redeem-error') as HTMLElement;
      const submit = panel.querySelector('#rw-redeem-submit') as HTMLButtonElement;

      const refresh = () => {
        const cost = Number(itemEl.selectedOptions[0]?.dataset.cost || 0);
        const mid = Number(memberEl.value);
        const bal = balanceOf(mid);
        const after = bal - cost;
        const ok = after >= 0;
        summary.replaceChildren();
        summary.insertAdjacentHTML('beforeend', `
          <div class="rw-redeem-summary__row"><span>${esc(t('rewards.balance'))}</span><strong>${fmtPoints(bal)}</strong></div>
          <div class="rw-redeem-summary__row"><span>${esc(t('rewards.cost'))}</span><strong>−${fmtPoints(cost)}</strong></div>
          <div class="rw-redeem-summary__row rw-redeem-summary__row--total ${ok ? '' : 'rw-redeem-summary__row--neg'}"><span>${esc(t('rewards.remaining'))}</span><strong>${fmtPoints(after)}</strong></div>`);
        // DER KNOPF BLEIBT BEDIENBAR (DESIGN.md D4, Critique R24 S3
        // "primary-disabled"): ein gesperrter Primaerknopf sagt nicht, WAS
        // fehlt. Die rote Restzeile zeigt es schon, das Absenden sagt es.
        affordableNow = ok;
        if (ok) errEl.hidden = true;
      };
      let affordableNow = true;
      memberEl.addEventListener('change', refresh);
      itemEl.addEventListener('change', refresh);
      refresh();

      (panel.querySelector('#rw-redeem-form') as HTMLFormElement).addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!affordableNow) {
          errEl.textContent = t('rewards.notEnoughPoints');
          errEl.hidden = false;
          return;
        }
        errEl.hidden = true;
        const modalContext = captureModalContext();
        submit.disabled = true;
        try {
          await api.post('/rewards/redemptions', {
            catalog_id: Number(itemEl.value),
            user_id: Number(memberEl.value),
            note: (panel.querySelector('#rw-redeem-note') as HTMLInputElement).value.trim() || undefined,
          });
          closeModal({ force: true, context: modalContext });
          toast(isAdmin() ? t('rewards.toastRedeemed') : t('rewards.toastRequested'));
          await reloadAfterSave(() => rewardsHooks.refreshActiveTab());
          refocusAfterRender();
        } catch (err) {
          // Zwischen Dialog-Aufbau und Absenden kann die letzte Einheit weg
          // sein - ein anderes Kind war schneller. Der Server sagt das mit
          // einem Code, nicht mit einem uebersetzten Satz (`out_of_stock`).
          errEl.textContent = rewardsErrorSentence(err, 'rewards.redeemError');
          errEl.hidden = false;
          submit.disabled = false;
        }
      });
    },
  });
}

export async function decideRedemption(id: number, action: string | undefined, btn: HTMLElement | null) {
  if (readOnly()) return;
  // KEINE RUECKFRAGE MEHR, AN KEINER DER DREI ENTSCHEIDUNGEN (Critique R23, D6).
  // Bis dahin fragte das harmlosere Ablehnen nach (die Punkte gehen ja zurueck),
  // und das Freigeben - der eine Schritt, nach dem das Kind etwas bekommt - lief
  // ohne Rueckweg durch (N4). Jetzt nimmt "Rueckgaengig" im Toast jede
  // Entscheidung am Server zurueck (`reopen`, routes/rewards.js): die Anfrage
  // steht wieder offen, das Guthaben wie vorher.
  const row = state.redemptions.find((r) => r.id === id) ?? null;
  if (btn) (btn as HTMLButtonElement).disabled = true;
  const context = captureModalContext();
  try {
    await api.patch(`/rewards/redemptions/${id}`, { action });
    offerUndo({
      message: decisionSentence(row, action),
      undo: async () => {
        await api.patch(`/rewards/redemptions/${id}`, { action: 'reopen' });
        await reloadAfterSave(() => rewardsHooks.refreshActiveTab());
      },
      onError: async (err: unknown) => {
        toast(rewardsErrorSentence(err), 'danger');
        await rewardsHooks.refreshActiveTab();
      },
    });
    // Die entschiedene Anfrage klappt aus, bevor die Liste ohne sie neu steht;
    // mit der letzten geht der ganze Abschnitt (Titel + Traeger).
    const rowEl = btn?.closest?.('.rw-pending') as Element | null;
    await collapseRow(rowEl, { group: rowEl?.closest?.('.rw-section'), selector: '.rw-pending' });
    await reloadAfterSave(() => rewardsHooks.refreshActiveTab());
  } catch (err) {
    if (btn) (btn as HTMLButtonElement).disabled = false;
    // VERGRIFFEN IST KEIN FEHLSCHLAG, SONDERN EINE ENTSCHIEDENE ANFRAGE (#1310).
    // Der Server hat sie abgelehnt und die Punkte zurueckgebucht; die Antwort
    // traegt den Grund als Code, weil sie die Sprache dieses Browsers nicht
    // kennt. Die Liste muss danach neu geladen werden - sonst stuende die
    // Anfrage hier weiter als offen, obwohl sie es nicht mehr ist.
    const apiErr = err as ApiErrorLike | null;
    const vergriffen = apiErr?.data?.reason === 'out_of_stock';
    // Reicht das Guthaben bei der Freigabe nicht mehr, bleibt die Anfrage
    // offen (#1734) - gebucht ist nichts, neu zu laden gibt es nichts.
    const ohneDeckung = apiErr?.data?.reason === 'insufficient_funds';
    const meldung = vergriffen ? t('rewards.outOfStock')
      : ohneDeckung ? t('rewards.money.insufficientOnApprove') : rewardsErrorSentence(err);
    // Als Dialog nur im Kontext von VOR der Anfrage (#2134): confirmModal geht
    // durch openModal und verdraengte sonst den Dialog, den der Nutzer
    // inzwischen geoeffnet hat, oder ginge auf der naechsten Seite auf. Dann
    // geht derselbe Satz als Toast hinaus.
    if (isModalContextCurrent(context)) await confirmModal(meldung, { confirmLabel: t('rewards.gotIt') });
    else toast(meldung, 'danger');
    // Auch ohne Deckung neu laden: das Guthaben neben der Anfrage ist der
    // Stand von vor der Absage - also genau der, der sie nicht mehr erklaert.
    // Ebenso, wenn die Anfrage inzwischen weg, schon entschieden oder mit dem
    // deaktivierten Konto zurueckgezogen ist (#1909): sie stuende sonst weiter
    // als offen da.
    const veraltet = isGone(err)
      || ['rewards_redemption_decided', 'account_deactivated', 'balance_too_large'].includes(apiErr?.data?.reason as string);
    if (vergriffen || ohneDeckung || veraltet) {
      await rewardsHooks.refreshActiveTab();
      refocusAfterRender();
    }
  }
}

/**
 * "<Objekt> <Verb>" fuer eine Entscheidung (R23, D6): welche Praemie, fuer
 * wen. Das Kind, das seine eigene Anfrage zurueckzieht, braucht keinen Namen.
 */
function decisionSentence(row: Redemption | null, action: string | undefined) {
  const reward = !row ? '' : isMoneyRequest(row)
    ? t(row.kind === 'deposit' ? 'rewards.money.ledgerDeposit' : 'rewards.money.ledgerWithdrawal')
    : row.reward_name;
  if (!reward) {
    return action === 'fulfill' ? t('rewards.toastApproved')
      : action === 'reject' ? t('rewards.toastRejected') : t('rewards.toastCancelled');
  }
  if (action === 'cancel') return t('rewards.toastCancelledNamed', { reward });
  const name = row!.user_name || '';
  if (!name) return t(action === 'fulfill' ? 'rewards.toastApproved' : 'rewards.toastRejected');
  return t(action === 'fulfill' ? 'rewards.toastApprovedNamed' : 'rewards.toastRejectedNamed', { reward, name });
}
