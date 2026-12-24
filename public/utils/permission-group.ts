/**
 * Modul: Gruppenschluessel der Rechtematrix zerlegen (#1009)
 * Zweck: Aus `typ:schluessel` die beiden Teile holen, wenn der SCHLUESSEL
 *        selbst Doppelpunkte enthalten darf.
 * Abhaengigkeiten: keine
 *
 * WARUM DAS EINE EIGENE DATEI IST UND KEIN split(':'). Die Rechtematrix
 * beschriftet jedes Segment-Control mit `module:<schluessel>` bzw.
 * `widget:<id>`. Fuer Kernmodule ist das ein Paar; fuer Fremdmodule nicht:
 *
 *   module:tasks              -> Kernmodul
 *   module:ext:mein-modul     -> Fremdmodul, Schluessel ist `ext:<modulId>`
 *   widget:countdown          -> Kern-Widget
 *   widget:mein-modul:kachel  -> Fremd-Widget, Id ist `<modulId>:<widgetId>`
 *
 * `const [type, key] = String(group).split(':')` nimmt aus den letzten beiden
 * Zeilen `key = 'ext'` bzw. `key = 'mein-modul'` - der Rest faellt weg. Genau
 * das war #1009: der Entwurf trug danach `modules['ext']`, und der Server
 * antwortete voellig zu Recht `Unknown module: ext`. Der Fehler sah nach einem
 * Serverproblem aus und stand in der Oberflaeche.
 *
 * Getrennt wird deshalb am ERSTEN Doppelpunkt: der Typ ist ein einzelnes Wort,
 * alles danach gehoert dem Schluessel. Dasselbe Muster wie `${var##*:}` in der
 * Shell, nur mit umgekehrter Blickrichtung - und mit demselben Fallstrick.
 *
 * NICHT ZU VERWECHSELN mit `id.split(':')[0]` an einer Widget-Id: dort ist die
 * ERSTE Komponente gesucht (die Modul-Id), und dafuer ist split richtig.
 */

/**
 * Zerlegt einen Gruppenschluessel in Typ und Schluessel.
 *
 * @param group - z.B. `module:ext:mein-modul`
 * @returns - leerer `key`, wenn kein
 *   Doppelpunkt vorkommt oder nichts dahinter steht. Der Aufrufer bricht
 *   darauf ab, statt `undefined` als Schluessel weiterzureichen.
 */
export function parsePermissionGroup(group: string | null | undefined): { type: string; key: string } {
  const raw = String(group ?? '');
  const sep = raw.indexOf(':');
  if (sep < 0) return { type: raw, key: '' };
  return { type: raw.slice(0, sep), key: raw.slice(sep + 1) };
}

/**
 * A capability is a summary deviation only when its effective value differs
 * from that capability's shipped default. Capabilities are not uniformly
 * opt-in: fasting ships allowed while household note-category management does
 * not, so comparing every capability with one global default inverts one of
 * the two states.
 */
export function isPermissionDeviation(item: { default?: string | null } | null | undefined, effectiveAccess: string): boolean {
  return effectiveAccess !== (item?.default ?? 'none');
}

/**
 * Resolves the access shown by a capability segment. Each capability owns its
 * shipped default: fasting defaults to allow while household note-category
 * management defaults to none. A user row may inherit a role value; a role row
 * falls straight through to the capability's own default.
 */
export function effectiveCapabilityAccess(
  item: { default?: string | null } | null | undefined,
  { mode, draft, inherited }: { mode?: string; draft?: string | null; inherited?: string | null } = {},
): string {
  if (draft && draft !== 'inherit') return draft;
  if (mode === 'user') return inherited ?? item?.default ?? 'none';
  return item?.default ?? 'none';
}
