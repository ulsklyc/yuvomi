/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { shopState, state } from './state.ts';
import type { ShoppingItem } from './types.ts';

/**
 * DIE ABSICHT, NICHT DER STAND.
 *
 * `state.items` traegt ausschliesslich, was der Server zuletzt gesagt hat. Was
 * der Nutzer WILL, steht hier: id -> { value, seq, listId, delta }. Die Zeile
 * zeigt die Ueberlagerung von beidem (`checkedOf`).
 *
 * Der Vorlaeufer vermischte die zwei in einem Feld. Dann braucht ein
 * Fehlschlag eine Ruecksprung-Grundlage, die Grundlage braucht eine
 * Bestaetigungsnummer, die Bestaetigung eine Ladenummer - sechs Felder, die
 * sich gegenseitig ueberschreiben, und sieben Review-Runden lang fand jede
 * neue Wache eine neue Reihenfolge zwischen ihnen. Getrennt gehalten gibt es
 * keinen Wert mehr, der veralten kann: ein Ruecksprung ist das ENTFERNEN der
 * Absicht, und was dann steht, ist der Serverstand.
 *
 * Vier Regeln, mehr nicht:
 *   - Antippen setzt die Absicht.
 *   - Scheitert der Schreibvorgang, faellt sie. Sie war nie wahr.
 *   - Traegt eine Ladeantwort den gewollten Wert, faellt sie. Sie ist erfuellt.
 *   - Gelingt der Schreibvorgang und sagt eine SPAETER begonnene Antwort etwas
 *     anderes, faellt sie auch: der Server hat sie gesehen und seither
 *     geaendert - jemand anderes im Haushalt. Ohne diese Regel lebte die
 *     Absicht ewig weiter und niemand koennte die Zeile je zurueckholen.
 *
 * Der Schreib-ERFOLG allein raeumt bewusst nichts: die ueberholende Antwort
 * kommt gerade danach, und wer hier raeumte, liesse sie den Stand
 * zurueckdrehen. Er vermerkt nur `settledAt`, damit die vierte Regel weiss, ab
 * wann eine Antwort etwas ueber diese Absicht aussagen KANN.
 *
 * Was der Umbau wegnimmt, sind `rollback` und `confirmedAt` - genau die zwei
 * Felder, die vier Review-Runden lang Befunde erzeugt haben, weil sie einen
 * WERT festhielten, der veralten konnte. `settledAt` haelt keinen Wert fest,
 * sondern eine Reihenfolge, und hat nie einen Befund erzeugt. `delta` ist die
 * Buchungsquittung des Zaehlers: was beim Setzen gebucht wurde, damit das
 * Zuruecknehmen exakt dasselbe abzieht.
 */
export const intents = new Map<number, { value: boolean | number; seq: number; listId: number | null; delta: number }>();
/**
 * Artikel, die lokal schon weg sind, deren Loeschung der Server aber noch nicht
 * in jeder Antwort widerspiegelt: Id -> { listId, checked, removedAt } fuer das
 * Undo-Fenster (`deleteItemUndoable`, `clearCheckedUndoable`) und den Moment
 * danach.
 *
 * Dasselbe Muster wie `intents`, nur fuer das Loeschen: `state.items` traegt
 * den Serverstand, und der Server hat den Artikel im Undo-Fenster noch. Landet
 * in diesen fuenf Sekunden eine Live-Auffrischung (jemand anderes hat die
 * Liste bewegt), ersetzt `loadItems` den Bestand mit der Serverantwort - und
 * die Zeile stuende wieder da, unter dem Toast, der sie als geloescht meldet.
 * Schlimmer: die Quittung des DELETE traegt danach als `before` genau die
 * Marke, die die Auffrischung gesetzt hat, der Feed rueckt vor, und die
 * naechste Abfrage laedt NICHT nach. Die Zeile bliebe stehen, bis sich die
 * Liste das naechste Mal bewegt. Und ein Zuruecknehmen im Fenster legte den
 * Schnappschuss neben die schon wieder vorhandene Zeile: zweimal Milch.
 *
 * Deshalb filtert `loadItems` diese Ids aus jeder Antwort: der Bestand nach
 * der Auffrischung ist der Serverstand OHNE die schwebenden Loeschungen, und
 * genau das ist der Stand, den die Quittung des DELETE dann meint. `loadLists`
 * zieht die Eintraege vom Zaehler im Reiter ab, aus demselben Grund: der Server
 * zaehlt den Artikel noch mit, die Anzeige nicht mehr.
 *
 * DER ERFOLG DES DELETE RAEUMT NICHT SOFORT - dieselbe Regel wie `settledAt`
 * beim Abhaken. Eine Antwort, die VOR dem DELETE losgeschickt wurde und danach
 * eintrifft, traegt den Artikel noch: sie hat den Server gelesen, als er ihn
 * hatte. Waere die Schwebe da schon geraeumt, kaeme die Zeile zurueck - und
 * bliebe, weil die Quittung die Marke des Feeds schon vorgerueckt hat und keine
 * Abfrage mehr nachlaedt. Genau dieses Fenster oeffnet die Live-Auffrischung
 * selbst: eine Abfrage stoesst `loadItems` an, und das Undo-Fenster schliesst,
 * waehrend der GET noch unterwegs ist. Deshalb bekommt der Eintrag beim Erfolg
 * die Ladenummer `removedAt = _loadSeq`: jede Antwort, die bis dahin begonnen
 * hat (`startedAt <= removedAt`), wird weiter gefiltert; eine spaeter begonnene
 * ist die Wahrheit des Servers. Der Eintrag faellt, sobald kein Ladevorgang
 * mehr unterwegs ist, der ihn noch tragen koennte (`pruneSettledRemovals`) -
 * bei ruhiger Seite also sofort. Ein Zuruecknehmen und ein FEHLGESCHLAGENER
 * DELETE raeumen dagegen sofort: der Server hat den Artikel, `restore` bringt
 * ihn zurueck, und jede Antwort darf ihn wieder tragen.
 */
export const pendingRemovals = new Map<number, { listId: number | null; checked: boolean; removedAt: number | null }>();
/**
 * Wann der Server einen Artikel zuletzt BESTAETIGT hat: id -> Ladenummer.
 *
 * Sie haengt am Artikel, nicht an der Absicht - denn sie ueberlebt diese. Wer
 * zweimal antippt, ersetzt die Absicht; die Bestaetigung des ersten Antippens
 * gilt trotzdem weiter, und eine Ladeantwort, die VOR ihr begann, darf den
 * Wert dieses Artikels nicht zurueckdrehen. Die uebrigen Artikel und die
 * Kategorien derselben Antwort landen ganz normal - deshalb je Artikel und
 * nicht als Wache ueber die ganze Antwort.
 */
export const settledAt = new Map<number, number>();

/**
 * Die Ladeordnung: eine Nummer je BEGONNENEM Ladevorgang, und je Liste die
 * Nummer des zuletzt ANGEWANDTEN.
 *
 * Die einzige verbliebene Zeitrechnung, und sie gehoert zum LADEN, nicht zur
 * Absicht: zwei Auffrischungen koennen sich ueberholen, und eine aeltere
 * Antwort darf den Stand nicht ueberschreiben, den eine juengere schon gesetzt
 * hat. Je Liste, weil ein Laden von Liste B ueber Liste A nichts aussagt.
 *
 * `_loadSeq` zaehlt Artikel- UND Listen-Ladevorgaenge: die Schwebe der
 * Loeschungen fragt bei beiden, ob eine Antwort vor oder nach dem DELETE
 * begonnen hat, und dafuer muss EINE Ordnung gelten. `_loadsInFlight` haelt
 * die Nummern der noch offenen Ladevorgaenge, damit die Schwebe weiss, ob noch
 * eine Antwort unterwegs ist, die einen geloeschten Artikel tragen koennte.
 */

export const _appliedLoad = new Map<number, number>();
export const _loadsInFlight = new Set<number>();

/** Einen Ladevorgang beginnen: Nummer ziehen und als offen vermerken. */
export function beginLoad() {
  const startedAt = ++shopState._loadSeq;
  _loadsInFlight.add(startedAt);
  return startedAt;
}

/** Einen Ladevorgang abschliessen - angewandt, verworfen oder gescheitert. */
export function endLoad(startedAt: number) {
  _loadsInFlight.delete(startedAt);
  pruneSettledRemovals();
}

/**
 * Ob eine Antwort, die bei `startedAt` begann, den schwebend geloeschten
 * Artikel noch tragen darf: im Undo-Fenster immer (der Server hat ihn), nach
 * dem DELETE nur, wenn sie vor der Bestaetigung losgeschickt wurde.
 */
export function removalHides(entry: { removedAt: number | null }, startedAt: number) {
  return entry.removedAt == null || entry.removedAt >= startedAt;
}

/**
 * Den Erfolg eines DELETE vermerken: ab jetzt filtert die Schwebe nur noch
 * Antworten, die vor diesem Moment begonnen haben.
 */
export function confirmRemovals(ids: number[]) {
  for (const id of ids) {
    const entry = pendingRemovals.get(id);
    if (entry) entry.removedAt = shopState._loadSeq;
  }
  pruneSettledRemovals();
}

/**
 * Bestaetigte Loeschungen fallen lassen, sobald keine Antwort mehr unterwegs
 * ist, die vor ihrer Bestaetigung begonnen hat. Ist nichts unterwegs, sofort.
 */
function pruneSettledRemovals() {
  let oldest = Infinity;
  for (const seq of _loadsInFlight) if (seq < oldest) oldest = seq;
  for (const [id, entry] of pendingRemovals) {
    if (entry.removedAt != null && entry.removedAt < oldest) pendingRemovals.delete(id);
  }
}

/**
 * Den Bestand verwerfen - und mit ihm die Zugehoerigkeit.
 *
 * Die beiden gehoeren zusammen, und getrennt gesetzt laufen sie auseinander:
 * nach `state.items = []` im Fehlerzweig behauptete `_itemsListId` weiter, der
 * (leere) Bestand gehoere zu dieser Liste, und die Wache in `loadItems` lehnte
 * die einzige brauchbare Antwort - die gecachte - als Rueckschritt ab. Der
 * Aufrufer loeschte den Fehler, und die Liste stand als echt leer da.
 */
export function clearItems() {
  state.items = [];
  shopState._itemsListId = null;
}

/** Was die Zeile ZEIGT: die Absicht, sonst der Serverstand. */
export function checkedOf(item: ShoppingItem) {
  const intent = intents.get(item?.id);
  return intent ? intent.value : (item?.is_checked ?? 0);
}

/**
 * Erfuellte Absichten fallen lassen: die Antwort traegt, was gewollt war.
 *
 * Der Vergleich ist der ganze Trick. Er braucht keine Uhr und keine
 * Ladenummer - eine Antwort, die den gewollten Wert traegt, BEWEIST, dass der
 * Server ihn hat, ganz gleich wann sie losgeschickt wurde. Und eine, die ihn
 * nicht traegt, beweist nichts: sie kann aelter sein als die Bearbeitung, aus
 * dem Offline-Cache kommen oder von einer fremden Aenderung erzaehlen. In
 * allen drei Faellen ist Warten richtig.
 */
export function settleIntents(items: ShoppingItem[], listId: number, { fromCache = false, startedAt = 0 } = {}) {
  // Eine Antwort aus dem Offline-Cache beweist nichts: sie kann beliebig alt
  // sein, und traegt sie den gewollten Wert zufaellig doch (zweimal antippen
  // fuehrt zum Ausgangswert zurueck), waere die Absicht faelschlich erfuellt.
  if (fromCache) return;
  for (const item of items) {
    const intent = intents.get(item.id);
    if (!intent || intent.listId !== listId) continue;
    // Erfuellt: die Antwort traegt, was gewollt war.
    const erfuellt = item.is_checked === intent.value;
    // Ueberholt: der Server hat diesen Artikel bestaetigt, und DIESE Antwort
    // begann danach - was sie sagt, ist juenger als die eigene Bearbeitung.
    const bestaetigt = settledAt.get(item.id);
    const ueberholt = bestaetigt != null && bestaetigt < startedAt;
    if (erfuellt || ueberholt) intents.delete(item.id);
  }
}

/**
 * Wartende Zeilen: Id -> steht sie gerade im Abschnitt „Abgehakt"? Der Wert
 * haelt fest, WO die Zeile wartet - `listSections` liest ihn, damit auch ein
 * Neuaufbau der Liste (jemand fuegt einen Artikel hinzu) sie nicht vorzeitig
 * umstellt.
 */
export const heldRows = new Map<number, boolean>();
