/**
 * Deleting a row with undo, and the deletes still pending.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { errorSentence, isGone } from '/utils/friendly-error.ts';
import { loadCareGrants } from './access.ts';
import { showToast } from '/utils/toast-show.ts';

/**
 * ZEILEN IN DER RUECKNAHMEFRIST (Codex an #1971): lokal schon entfernt, am
 * Server noch da, bis ihr Loeschen nach fuenf Sekunden laeuft. Laedt ein
 * Bereich in dieser Zeit nach (ein anderes Loeschen kam mit "gibt es nicht
 * mehr" zurueck, ein Speichern, der Bilanz-Abruf der Naehrwerte), kaemen sie
 * sonst zurueck - und blieben stehen, weil ihr eigenes Loeschen nicht nachlaedt.
 *
 * Je Bereich: Id -> Ladenummer, ab der die Zeile nicht mehr zu filtern ist.
 * Solange das Loeschen aussteht, Infinity. Ist es gelungen, die Nummer des
 * letzten BEGONNENEN Ladens: eine Antwort, die vorher losging, kann die Zeile
 * noch tragen und bleibt gefiltert, auch wenn eine spaeter begonnene schon da
 * war (#3838); ein Laden, das danach beginnt, ist massgeblich und wird nicht
 * gefiltert (eine spaeter vergebene gleiche Id bliebe sonst unsichtbar). Der
 * Eintrag bleibt dafuer stehen, eine Zahl je Loeschen. Scheitert das Loeschen oder wird es
 * zurueckgenommen, geht der Eintrag sofort.
 */
/** Bereiche mit Ruecknahmefrist und ihre laufende Ladenummer. */
type PendingArea = 'vitals' | 'prevention' | 'nutrition' | 'labResults' | 'medSchedules';
/** Bereiche, deren Zeilen im Dialog geloescht werden (Rueckfrage statt Undo). */
type HiddenArea = 'activity' | 'cyclePeriods' | 'cycleLogs' | 'medLogs';

export const pendingDeletes: Record<PendingArea, Map<number, number>> = {
  vitals: new Map(), prevention: new Map(), nutrition: new Map(), labResults: new Map(), medSchedules: new Map(),
};
const loadCounter: Record<PendingArea, number> = { vitals: 0, prevention: 0, nutrition: 0, labResults: 0, medSchedules: 0 };

/** Nummer eines Ladens, das JETZT beginnt (vor dem Abruf zu ziehen). */
export function beginLoad(area: PendingArea) {
  loadCounter[area] += 1;
  return loadCounter[area];
}

export function withoutPendingDeletes<T extends { id: number }>(area: PendingArea, rows: T[], load: number) {
  const pending = pendingDeletes[area];
  if (!pending.size) return rows;
  return rows.filter((row) => !(load <= (pending.get(row.id) ?? -1)));
}

export async function commitPendingDelete(area: PendingArea, id: number, run: () => Promise<unknown>) {
  try {
    await run();
  } catch (err) {
    pendingDeletes[area].delete(id);
    throw err;
  }
  pendingDeletes[area].set(id, loadCounter[area]);
}

/** A medication or lab report deleted on this page, by id: settles to whether the server did it. */
const containerDeletes = { labResults: new Map<number, Promise<boolean>>(), medSchedules: new Map<number, Promise<boolean>>() };

/** Deletes a container and remembers it for the rows still in their undo window. */
export async function deleteContainer(area: keyof typeof containerDeletes, id: number, path: string) {
  const request = api.delete(path);
  containerDeletes[area].set(id, request.then(() => true, () => false));
  await request;
}

/**
 * Deletes one row of a container once its undo window is over. "Not found" is
 * the wanted end only when the container was deleted HERE and took the row
 * along; otherwise it may also mean that the care grant is gone (see below).
 */
export function commitRowOfContainer(area: keyof typeof containerDeletes, id: number, containerId: number, path: string, keepalive?: boolean) {
  return commitPendingDelete(area, id, async () => {
    try {
      await api.delete(path, { keepalive });
    } catch (err) {
      if (!isGone(err) || !(await containerDeletes[area].get(containerId))) throw err;
    }
  });
}

export function markPendingDelete(area: PendingArea, id: number) {
  pendingDeletes[area].set(id, Infinity);
}

/**
 * EIN LOESCHDIALEKT IM MODUL (Critique R23, G5-3/D6). Messung, Vorsorge und
 * Naehrwerte gingen mit Rueckgaengig, Einnahme-Eintrag, Aktivitaet, Periode und
 * Tageseintrag mit Rueckfrage - ohne dass einer davon mehr mitnahm als sich
 * selbst. Jetzt fragen nur noch die Behaelter (Medikament mit Protokoll,
 * Laborbefund mit Werten); die Zeilen gehen sofort aus dem Bild und am Server
 * erst mit dem Ende der Toast-Frist.
 *
 * Die Bereiche hier laden nach dem Loeschen frisch vom Server; was in der Frist
 * steht, filtern ihre Lader heraus (`visibleRows`).
 */
const hiddenRows: Record<HiddenArea, Set<number>> = { activity: new Set(), cyclePeriods: new Set(), cycleLogs: new Set(), medLogs: new Set() };

export function visibleRows<T extends { id: number }>(area: HiddenArea, rows: T[] | null | undefined) {
  const hidden = hiddenRows[area];
  return hidden.size ? (rows ?? []).filter((row) => !hidden.has(row.id)) : (rows ?? []);
}

export function deleteRowWithUndo({ area, id, path, message, reload, errorKey }: {
  area: HiddenArea;
  id: number;
  path: string;
  message: string;
  reload: () => void | Promise<void>;
  errorKey: string;
}) {
  hiddenRows[area].add(id);
  reload();
  scheduleUndoableDelete({
    // Eine 404 ist hier NIE ein Erfolg (Codex an #1971): sie heisst "geloescht"
    // ODER "Betreuung entzogen, die Zeile steht noch". Dann der Satz und der
    // frische Stand vom Server - restore laedt ohnehin.
    commit: async ({ keepalive }: { keepalive?: boolean } = {}) => {
      await api.delete(path, { keepalive });
      await reload();
      hiddenRows[area].delete(id);
    },
    restore: async (err) => {
      hiddenRows[area].delete(id);
      if (err) showToast(errorSentence(err, errorKey), 'danger');
      if (err && isGone(err)) await loadCareGrants();
      await reload();
    },
    message,
  });
}
