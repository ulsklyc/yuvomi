/**
 * Module: the dirty base of a dialog (phase 4, R3)
 * Purpose: Which fields a form had when it opened, and whether they changed.
 * Dependencies: ./state.ts.
 */
import { modal, type DirtyBase, type FormField } from './state.ts';

// Dieselbe Basis, auffindbar ueber ihr Panel - auch waehrend das Formular unter
// einer Rueckfrage geparkt ist und `modal.formSnapshot` dem Dialog darueber
// gehoert (swapFieldsKeepingDirtyBase).
const _dirtyBaseByPanel = new WeakMap<Element, DirtyBase>();

// `[data-dirty-ignore]` opts a single control OUT of the dirty comparison
// (S-14): a purely structural/UI-mode field (e.g. a hidden `mode` input that a
// segmented control rewrites on every click, with no typed content of its
// own) would otherwise make `isFormDirty()` report a change the user never
// made - switching segments alone triggered "Discard changes?" with zero
// typed input. Opt-in per field, not a blanket exclusion of disabled/hidden
// fieldsets: a real field that starts disabled/hidden (e.g. a conditional
// fieldset a mode enables) must still count once it holds typed content.
export function serializeForm(container: ParentNode): string {
  return formFields(container).map(serializeField).join('&');
}

function formFields(container: ParentNode): FormField[] {
  return Array.from(container.querySelectorAll<FormField>(
    'input:not([type="file"]):not([data-dirty-ignore]), select:not([data-dirty-ignore]), textarea:not([data-dirty-ignore])'
  ));
}

// EIN HAKEN IST SEIN ZUSTAND, NICHT SEIN WERT (#1775). Eine Checkbox traegt
// als `value` "on" (oder was das Markup ihr gab), ob sie gesetzt ist oder
// nicht - verglichen wurde also ein Text, der sich nie aendert: wer nur
// "Aktiv" umlegte und den Dialog schloss, verlor die Aenderung ohne die
// Verwerfen-Frage. Fuer Checkbox und Radio steht deshalb `checked` mit im
// Schnappschuss. Ein Blatt, dessen Haken SOFORT wirken und gespeichert sind,
// ist ein Ansichtsblatt und oeffnet mit `dirtyGuard: false`.
function serializeField(el: FormField): string {
  const state = el.type === 'checkbox' || el.type === 'radio' ? `:${(el as HTMLInputElement).checked ? 1 : 0}` : '';
  return `${el.name || el.id}=${el.value}${state}`;
}

export function isFormDirty(container: ParentNode): boolean {
  // Ein Ansichtsblatt hat nichts Ungespeichertes - siehe modal.dirtyGuard.
  if (!modal.dirtyGuard) return false;
  if (modal.formSnapshot === null) return false;
  return serializeForm(container) !== modal.formSnapshot.entries.join('&');
}

// Die Basis steht JE FELD da, nicht als ein Text, und merkt sich das ELEMENT
// zu jedem Eintrag: nur so laesst sich spaeter sagen, welcher Eintrag zu
// welchem Feld gehoert, egal wie viele Felder inzwischen dazukamen oder
// gingen (swapFieldsKeepingDirtyBase). Verglichen wird weiter der eine Text -
// fuer jeden Dialog, der nie Felder tauscht, ist das der Vergleich von immer.
export function _takeDirtyBase(panel: Element): DirtyBase {
  const fields = formFields(panel);
  const base = { fields, entries: fields.map(serializeField) };
  _dirtyBaseByPanel.set(panel, base);
  return base;
}

export function _snapshotNow(): void {
  if (!modal.overlay) return;
  modal.formSnapshot = _takeDirtyBase(modal.overlay.querySelector('.modal-panel') ?? modal.overlay);
}

/**
 * Setzt die Dirty-Basis auf den aktuellen Feldstand.
 *
 * Nötig, wenn ein Formular erst NACH dem Öffnen entsteht: Der Snapshot beim
 * Öffnen erfasst dann eine Detailansicht ohne Felder, also den leeren String.
 * Sobald das Formular gemountet ist, liefert `serializeForm` plötzlich
 * `title=Zahnarzt&…`, und das Schließen fragt „Änderungen verwerfen?", obwohl
 * niemand etwas geändert hat.
 *
 * Der zweite, verzögerte Snapshot spiegelt `openModal`: Felder, die per API
 * nachgeladen werden (Selects, Datepicker), sind erst danach befüllt.
 */
export function refreshDirtySnapshot(): void {
  _snapshotNow();
  if (modal.formTimeout) clearTimeout(modal.formTimeout);
  modal.formTimeout = setTimeout(_snapshotNow, 150);
}

/**
 * Tauscht Felder im offenen Formular, ohne dass der Tausch als Eingabe zaehlt
 * (#1784).
 *
 * Wer einem offenen Dialog Felder NACHREICHT (eine Auswahl, deren Optionen erst
 * jetzt geladen sind), veraendert, was `serializeForm` liest - und das
 * Schliessen fragt "Aenderungen verwerfen?", obwohl niemand etwas angefasst
 * hat. `refreshDirtySnapshot()` waere hier die falsche Antwort: es friert den
 * JETZIGEN Stand ein und damit auch, was der Nutzer inzwischen getippt hat -
 * das Schliessen ginge ohne Frage durch, und die Eingabe waere still weg.
 *
 * Deshalb je ELEMENT. Die Basis kennt zu jedem Eintrag sein Feld:
 *   - was der Tausch ENTFERNT, faellt aus der Basis;
 *   - was er NEU bringt, geht mit dem Stand hinein, den `swap` ihm gegeben hat,
 *     an der Stelle, an der es im Formular steht;
 *   - alles andere bleibt, wie es war. Eine getippte Eingabe bleibt eine
 *     Aenderung, und wer sie zuruecknimmt, ist wieder sauber. Eine Zeile, die
 *     der Nutzer vor dem Tausch hinzugefuegt hat, bleibt ebenfalls eine - sie
 *     war schon da und kommt deshalb NICHT in die Basis; nimmt er sie wieder
 *     weg, steht der Dialog im Oeffnungszustand.
 *
 * Die Basis wird ueber das Panel gefunden und AN ORT UND STELLE geaendert. Sie
 * ist dasselbe Objekt, das ein geparktes Formular in seinem Token traegt - der
 * Tausch erreicht es also auch unter einer Rueckfrage, und das Zurueckholen
 * bringt die nachgefuehrte Basis mit.
 *
 * `swap` laeuft synchron und IMMER - auch fuer ein Panel ohne Basis.
 *
 * @param {Element} panel - das `.modal-panel`, das `onSave` bekommen hat
 * @param {() => void} swap - der Tausch samt allem, was die neuen Felder
 *   programmatisch setzt (Vorauswahl), bevor der Nutzer sie zu sehen bekommt
 */
export function swapFieldsKeepingDirtyBase(panel: Element, swap: () => void): void {
  const base = _dirtyBaseByPanel.get(panel) ?? null;
  const before = (base ? new Set(formFields(panel)) : null) as Set<FormField>;
  swap();
  if (!base) return;
  const after = formFields(panel);
  const present = new Set(after);
  // Vom Tausch entfernt: vorher da, jetzt weg. Was schon VOR dem Tausch
  // fehlte, hat der Nutzer entfernt - das bleibt als Aenderung in der Basis.
  const swappedOut = (el: FormField) => before.has(el) && !present.has(el);
  const rows = base.fields.map((el, i): [FormField, string] => [el, base.entries[i] as string]).filter(([el]) => !swappedOut(el));
  const known = new Set(rows.map(([el]) => el));
  // Neu ist, was weder vorher da war noch in der Basis steht. Was vorher da
  // war und nicht in der Basis steht, hat der Nutzer hinzugefuegt.
  const added = after.filter((el) => !known.has(el) && !before.has(el));
  const gap = base.fields.findIndex(swappedOut);
  if (gap >= 0) {
    // Der Tausch ERSETZT: das Neue nimmt den Platz dessen ein, was er entfernt
    // hat - gezaehlt in der Basis, nicht im Formular, denn dort koennen Zeilen
    // des Nutzers dazwischenstehen oder fehlen.
    // `gap` ist das ERSTE Entfernte - davor steht also nichts, was fehlt.
    rows.splice(gap, 0, ...added.map((el): [FormField, string] => [el, serializeField(el)]));
  } else {
    // Der Tausch fuegt nur HINZU: hinter das naechste Feld davor, das die
    // Basis kennt.
    const fresh = new Set(added);
    let anchor: FormField | null = null;
    for (const el of after) {
      if (known.has(el)) { anchor = el; continue; }
      if (!fresh.has(el)) continue;
      const at = anchor ? rows.findIndex(([row]) => row === anchor) + 1 : 0;
      rows.splice(at, 0, [el, serializeField(el)]);
      known.add(el);
      anchor = el;
    }
  }
  base.fields = rows.map(([el]) => el);
  base.entries = rows.map(([, entry]) => entry);
}
