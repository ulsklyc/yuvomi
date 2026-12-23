/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { api } from '/api.js';
import { vibrate, acknowledgeCheck } from '/utils/tactile.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { t } from '/i18n.js';
import { isAlreadyDeleted } from '/utils/friendly-error.ts';
import { shopState, state } from './state.ts';
import { intents, pendingRemovals, settledAt, confirmRemovals, checkedOf } from './sync.ts';
import { readOnly } from './access.ts';
import { renderTabs } from './views/tabs.ts';
import { updateCheckedActions } from './bulk.ts';
import { holdPlacement, placeOrHold, settleItemPlacements, updateItemRow, updateItemsList } from './views/placement.ts';
import { updateListCounter } from './data.ts';
import { acknowledgeOwnChange } from './live.ts';
import { reportError, reloadAfterGone } from './errors.ts';

/** Der Haken einer Artikelzeile - das Element, das die Quittung traegt. */
function checkOf(container: HTMLElement, id: number) {
  return container.querySelector<HTMLElement>(`.swipe-row[data-swipe-id="${id}"] .item-check`);
}

/**
 * @param {object} [opts]
 * @param {boolean} [opts.settleNow] die Zeile zieht sofort um statt nach der Pause
 * @param {object|null} [opts.extra] weitere Felder, die MIT dem Haken in
 *   derselben Anfrage geschrieben werden (das Zurueckholen ueber das
 *   Eingabefeld: Menge, Kategorie). Eine Anfrage, damit es kein Halb gibt -
 *   die Route schreibt alle Felder in einem UPDATE oder keines.
 * @returns {Promise<object|undefined>} die Antwort des Servers; undefined, wenn
 *   nichts geschrieben wurde oder der Schreibvorgang scheiterte
 */
export async function toggleShoppingItem(id: number, checked: boolean | number, container: HTMLElement, { settleNow = false, extra = null }: { settleNow?: boolean; extra?: Record<string, unknown> | null } = {}) {
  // Dritte Linie hinter Markup und Handler-Riegel: auch ein Aufruf, den ein
  // Rechtewechsel ueberholt hat, schickt nichts.
  if (readOnly()) return;
  const newVal = checked ? 0 : 1;
  const listId = state.activeListId;
  const item   = state.items.find((i) => i.id === id);

  // EINE ABSICHT, DIE HIER ERSETZT WIRD, MUSS ZWEI DINGE HINTERLASSEN.
  //
  // Ihre Zaehlerbuchung: die wird zurueckgenommen, denn die neue bucht gleich
  // ihre eigene. Sonst blieb die des ersten Antippens stehen, wenn dessen
  // Schreibvorgang spaeter schweigend scheitert (er ist ja ueberstimmt).
  //
  // Und ihren bestaetigten Wert: hat der Server sie schon angenommen, ist das
  // ab jetzt der SERVERSTAND. Ohne diese Zeile ging die Bestaetigung mit der
  // Absicht verloren, und ein Fehlschlag der neuen sprang an ihr vorbei auf
  // einen Stand zurueck, den der Server nicht mehr hatte.
  const vorher = intents.get(id);
  if (vorher) updateListCounter(vorher.listId, 0, -vorher.delta);

  // Das Delta zaehlt gegen den SERVERSTAND, nicht gegen das Gezeigte: so ist
  // jede Absicht fuer sich verrechenbar, und ihr Zuruecknehmen trifft genau
  // ihre eigene Buchung.
  const delta = (newVal ? 1 : 0) - (item?.is_checked ? 1 : 0);

  // Wo die Zeile JETZT steht - vor der neuen Absicht gelesen (siehe holdPlacement).
  const shownTicked = Boolean(item && checkedOf(item));
  const seq = ++shopState._checkSeq;
  intents.set(id, { value: newVal, seq, listId, delta });
  // HAPTIK IM MOMENT DES TIPPS (Critique 2026-10-05, R16). Sie stand nach der
  // Serverantwort: die Zeile wechselte sofort, das Vibrieren kam mit der
  // Leitung hinterher. Die Zeile ist optimistisch, also ist es ihre Quittung auch.
  vibrate(10);
  if (item) {
    // Nur die betroffene Zeile aktualisieren — kein Komplett-Re-Render,
    // damit die Scroll-Position der Liste erhalten bleibt (Issue #276).
    updateItemRow(container, item);
    // DIE QUITTUNG GEHOERT DIESEM TIPP (R18). Sie hing als CSS-Animation an
    // `.item-check--checked` und lief deshalb bei jedem Neuzeichnen auf allen
    // abgehakten Zeilen. `updateItemRow` selbst quittiert nichts: es laeuft
    // auch fuer fremde Aenderungen und beim Zuruecksetzen nach einem Fehler.
    acknowledgeCheck(checkOf(container, id), { checked: newVal === 1 });
    // Die Zeile zieht um, sobald man innehaelt (#1816) - als einzelner Knoten,
    // die Liste um sie herum bleibt stehen. Das Zurueckholen ueber das
    // Eingabefeld wartet nicht: dort ist der Umzug selbst die Quittung.
    if (settleNow) settleItemPlacements(container, [id]);
    else holdPlacement(container, id, shownTicked);
    // userChecked NUR beim Abhaken selbst (#1039): das Zurueckholen eines
    // Artikels eroeffnet keinen neuen Feedback-Batch.
    updateCheckedActions(container, { userChecked: newVal === 1 });
    updateListCounter(listId, 0, delta);
    renderTabs(container);
  }

  try {
    const antwort = await api.patch(`/shopping/items/${id}`, { ...extra, is_checked: newVal });
    acknowledgeOwnChange(antwort);
    // BEWUSST OHNE AUFRAEUMEN. Die Absicht faellt erst, wenn eine Ladeantwort
    // den Wert traegt (`settleIntents`) - der Erfolg allein beweist der Zeile
    // nichts gegen eine Antwort, die gleich danach mit dem alten Stand kommt.
    //
    // Eine Ausnahme: ist diese Absicht schon ueberstimmt, wird ihr Ausgang
    // sonst gar nicht verbucht. Der Server steht jetzt auf `newVal`, also
    // gehoert das in den SERVERSTAND - nicht in die Absicht, die einem
    // spaeteren Antippen gehoert.
    // Der Server traegt jetzt `newVal` - das ist ab hier der SERVERSTAND, ganz
    // gleich ob diese Absicht noch die aktuelle ist. Der Zeitstempel daneben
    // schuetzt ihn vor einer Antwort, die vorher losgeschickt wurde.
    const current = state.items.find((i) => i.id === id);
    if (current) {
      // Verschiebt die Bestaetigung den Serverstand unter einer noch offenen
      // Absicht weg, war deren Buchung gegen die ALTE Basis gerechnet. Die
      // Anzeige aendert sich nicht (die Absicht ueberlagert weiter), also darf
      // der Zaehler jetzt nicht wandern - aber das Delta muss mitziehen,
      // damit sein Zuruecknehmen spaeter auf dem richtigen Wert landet.
      const offen = intents.get(id);
      if (offen) offen.delta -= (newVal ? 1 : 0) - (current.is_checked ? 1 : 0);
      current.is_checked = newVal;
    }
    settledAt.set(id, shopState._loadSeq);
    return antwort;
  } catch (err) {
    // ZWEI GRUENDE, WARUM DIE EIGENE ABSICHT NICHT MEHR DA IST, und sie fuehren
    // auseinander. Ueberstimmt: ein neueres Antippen steht an, dessen Ausgang
    // entscheidet ueber Zeile, Zaehler UND Meldung - hier ist nichts zu tun.
    // Erfuellt: eine Antwort trug den Wert schon, weil jemand anderes im
    // Haushalt dasselbe getan hat. Dann steht die Zeile richtig, aber der
    // EIGENE Schreibvorgang ist trotzdem gescheitert und gehoert gemeldet.
    const intent = intents.get(id);
    if (intent && intent.seq !== seq) return;
    if (intent) {
      // DIE ABSICHT FAELLT, mehr passiert nicht. Was die Zeile danach zeigt,
      // ist der Serverstand - der aktuellste, den wir haben, auch wenn eine
      // Auffrischung ihn zwischendurch ausgetauscht hat. Es gibt keinen
      // gemerkten Wert mehr, der dabei veralten koennte.
      intents.delete(id);
      // Der Zaehler nimmt GENAU die Buchung zurueck, die das Setzen gemacht
      // hat - deshalb liegt sie in der Absicht und wird nicht neu berechnet.
      updateListCounter(intent.listId, 0, -intent.delta);
      const current = state.items.find((i) => i.id === id);
      if (current) {
        updateItemRow(container, current);
        // Der Haken ist zurueck, also auch die Zeile - aber nicht unter dem
        // Finger: laeuft gerade eine Pause, wartet sie mit.
        placeOrHold(container, id);
        updateCheckedActions(container);
      }
      renderTabs(container);
    }
    // ZURUECKGEROLLT HEISST: DIESER ARTIKEL, DIESER STAND, NOCH EINMAL (Critique
    // R21, D15). Wo die eigene Absicht zurueckgenommen wurde, nennt der Satz
    // den Artikel und wie er jetzt wieder steht. Hat jemand anderes dasselbe
    // getan (die Absicht ist erfuellt, die Zeile steht richtig), stimmt "wieder
    // offen" nicht - dort bleibt der allgemeine Satz.
    const name = state.items.find((i) => i.id === id)?.name;
    if (intent && name) {
      reportError(err, container, newVal ? 'common.errorCheckRolledBack' : 'common.errorUncheckRolledBack', { name });
    } else {
      reportError(err, container);
    }
  }
  return undefined;
}

/**
 * Löschen eines Artikels, fünf Sekunden lang widerrufbar: die Zeile geht sofort,
 * der Server-Delete erst nach Ablauf des Fensters (`scheduleUndoableDelete`).
 *
 * Benannt und geteilt, weil das Löschen in dieser Liste über ZWEI Wege geht -
 * den Knopf in der Zeile und die Wischgeste. Als Kopie nebeneinander lief das
 * auseinander: der Knopf hatte den Rückweg, der Wisch rief `api.delete` direkt
 * und löschte sofort und endgültig. Das war die einzige Stelle der App, an der
 * eine Geste unwiderruflich Daten entfernt - wer sie in Aufgaben und
 * Geburtstagen als harmlos gelernt hat, verlor hier ohne Rückweg.
 */
export function deleteItemUndoable(id: number, container: HTMLElement) {
  if (readOnly()) return;
  const item     = state.items.find((i) => i.id === id);
  const snapshot = item ? { ...item } : null;
  // Was die Zeile ZEIGT - danach richtet sich, was der Zaehler abzieht. Der
  // Schnappschuss daneben traegt den Serverstand, weil `state.items` nur den
  // fuehrt; eine noch laufende Absicht bleibt in ihrer Karte liegen und
  // ueberlagert den Artikel wieder, wenn das Loeschen zurueckgenommen wird.
  //
  // FRUEHER STAND HIER EIN SONDERFALL: der Merker musste beim Loeschen
  // aufgeraeumt und der Schnappschuss von einem optimistischen Wert
  // zurueckgezogen werden, sonst buchte ein spaeterer Fehlschlag ein zweites
  // Mal (gemessen: `item_total: 0, item_checked: -1`). Mit getrennter Absicht
  // gibt es nichts zurueckzuziehen und nichts doppelt zu buchen.
  const gebucht = Boolean(item && checkedOf(item));
  // DIE BUCHUNG DER OFFENEN ABSICHT IST MIT DIESEM LOESCHEN ABGEGOLTEN: der
  // Zaehler zieht gleich die ANZEIGE ab, und die enthaelt sie. Bliebe die
  // Quittung stehen, buchte ein spaeterer Fehlschlag ein zweites Mal ab -
  // gemessen `item_checked: -1` an einer einelementigen Liste.
  const offen = intents.get(id);
  if (offen) offen.delta = 0;
  // DIE LISTE GEHOERT ZUR AKTION, NICHT ZUM ZEITPUNKT DER RUECKNAHME. Das
  // Undo-Fenster ist fuenf Sekunden lang, und ein Listenwechsel darin tauscht
  // `state.items` samt `state.activeListId` aus. Wer danach zurueckholte, legte
  // den Artikel in die FALSCHE Liste und zaehlte deren Zaehler hoch. Steht so
  // schon seit dem Knopf; mit dem Wisch daneben ist es nur viel leichter zu
  // treffen.
  const listId = state.activeListId;

  // Optimistisch entfernen - und als schwebend vermerken, damit eine
  // Live-Auffrischung im Undo-Fenster die Zeile nicht zurueckbringt.
  pendingRemovals.set(id, { listId, checked: gebucht, removedAt: null });
  state.items = state.items.filter((i) => i.id !== id);
  updateItemsList(container);
  updateListCounter(listId, -1, gebucht ? -1 : 0);
  renderTabs(container);

  scheduleUndoableDelete({
    message: t('shopping.itemDeletedToast', { name: snapshot?.name ?? '' }),
    commit: async ({ keepalive }) => {
      let response;
      let alreadyGone = false;
      try {
        response = await api.delete(`/shopping/items/${id}`, { keepalive });
      } catch (err) {
        // JEMAND ANDERES HAT DEN ARTIKEL SCHON GELOESCHT: das Ziel ist
        // erreicht, also gilt das als Erfolg - kein Toast, und die Zeile kommt
        // nicht zurueck (`isAlreadyDeleted`). Alles andere ist ein Fehler.
        alreadyGone = isAlreadyDeleted(err, 'shopping_item_not_found');
        if (!alreadyGone) {
          // Schlaegt das DELETE fehl, bringt `restore` die Zeile zurueck, und
          // jede Antwort darf sie wieder tragen - sofort, nicht erst spaeter.
          pendingRemovals.delete(id);
          throw err;
        }
      }
      // Ohne Antwort gibt es keine Quittung: die Marke des Feeds bleibt stehen.
      if (response) acknowledgeOwnChange(response);
      // Bestaetigt, aber noch nicht geraeumt: eine Antwort, die vor dem DELETE
      // losging, traegt den Artikel noch (siehe `pendingRemovals`).
      confirmRemovals([id]);
      // Endgueltig weg: die Absicht kann von keiner Antwort mehr erfuellt oder
      // ueberholt werden und laege sonst tot in der Karte. Bis hierher bleibt
      // sie liegen - ein Zuruecknehmen im Undo-Fenster braucht sie, damit die
      // wiederhergestellte Zeile zeigt, was der Server inzwischen hat.
      intents.delete(id);
      // Der Stand der Seite war veraltet, also holt sie den frischen - still,
      // und erst NACH `confirmRemovals`: die Antwort beginnt dann nach der
      // Bestaetigung und gilt als Wahrheit des Servers, auch fuer den Zaehler.
      // Nicht beim Verlassen der Seite (`keepalive`): da zeichnet niemand mehr.
      if (alreadyGone && !keepalive) reloadAfterGone(container);
    },
    restore: (err) => {
      pendingRemovals.delete(id);
      if (snapshot) {
        // Der sichtbare Zustand nur, wenn die Liste noch die gezeigte ist -
        // sonst gehoert `state.items` bereits einer anderen. Der Server hat
        // nichts geloescht, also bringt `switchList` den Artikel beim
        // Zurueckwechseln ohnehin mit. Und nur, wenn die Zeile nicht schon
        // wieder da ist - sonst stuende sie zweimal.
        if (state.activeListId === listId && !state.items.some((i) => i.id === id)) {
          state.items.push(snapshot);
          state.items.sort((a, b) => a.id - b.id);
          updateItemsList(container);
        }
        // Zurueckgeholt wird die ANZEIGE, also samt der noch offenen Absicht -
        // und damit ist deren Quittung wieder gueltig. Sie wird berechnet,
        // nicht aufbewahrt: der Abstand zwischen dem, was sie will, und dem
        // Serverstand des Schnappschusses.
        if (offen && intents.get(id) === offen) {
          offen.delta = (offen.value ? 1 : 0) - (snapshot.is_checked ? 1 : 0);
        }
        updateListCounter(listId, 1, checkedOf(snapshot) ? 1 : 0);
        renderTabs(container);
      }
      if (err) reportError(err, container);
    },
  });
}
