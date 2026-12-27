/**
 * Modul: Kennungen der Kalender-Sync-Ziele (#620)
 * Zweck: Eine Quelle für das Format, mit dem Event-Modal und Einstellungen ein
 *        Sync-Ziel benennen. Das Format wurde bisher an jeder Verwendungsstelle
 *        von Hand zusammengesetzt und wieder zerlegt; das Standard-Ziel wäre die
 *        dritte Stelle gewesen. Läuft eine davon aus dem Tritt, zeigt die
 *        Einstellungsseite stillschweigend "Lokal speichern", während in der
 *        Datenbank ein gültiges Ziel steht.
 * Abhängigkeiten: keine (bewusst frei von DOM und i18n, damit direkt testbar)
 *
 * Format:
 *   ''                              lokal speichern
 *   'google:<calendarId>'           Google-Kalender
 *   'caldav:<accountId>|<url>'      CalDAV-Kalender eines Kontos
 *   'outlook:<accountId>|<id>'      Outlook-Kalender eines Kontos (Graph-Id)
 */

export const SYNC_TARGET_LOCAL = '';

/** Ein Google-Kalender, wie /calendar/sync-targets ihn liefert. */
type GoogleSyncTarget = {
  id: string;
  summary?: string | null;
  calendarRefId?: number | null;
  defaultAssigneeUserIds?: number[] | null;
  defaultAssigneeUserId?: number | null;
};

/** Ein CalDAV-Kalender, wie /calendar/sync-targets ihn liefert. */
type CaldavSyncTarget = {
  accountId: number;
  accountName: string;
  calendarUrl: string;
  calendarName?: string | null;
  calendarRefId?: number | null;
  defaultAssigneeUserIds?: number[] | null;
  defaultAssigneeUserId?: number | null;
};

/** Ein Outlook-Kalender, wie /calendar/sync-targets ihn liefert. */
type OutlookSyncTarget = {
  accountId: number;
  accountName: string;
  calendarId: string;
  calendarName?: string | null;
  defaultAssigneeUserIds?: number[] | null;
  defaultAssigneeUserId?: number | null;
};

/** Die Antwort von /calendar/sync-targets, nach Anbieter gruppiert. */
export type SyncTargets = {
  google?: GoogleSyncTarget[] | null;
  caldav?: CaldavSyncTarget[] | null;
  outlook?: OutlookSyncTarget[] | null;
};

/** Die uebersetzten Beschriftungen der Auswahlliste. */
export type SyncTargetLabels = {
  local: string;
  google: string;
  caldav: string;
  outlook?: string;
  unavailable: string;
};

/** Eine Option der Ziel-Auswahlliste. */
export type SyncTargetOption = {
  value: string;
  label: string;
  group: string | null;
};

/** Zerlegte Kennung eines Sync-Ziels. */
export type SyncTargetValue =
  | { kind: 'local' }
  | { kind: 'google'; calendarId: string }
  | { kind: 'caldav'; accountId: number; calendarUrl: string }
  | { kind: 'outlook'; accountId: number; calendarId: string };

/** Ergebnis der Zielwahl ueber die Zuweisung. */
export type AssigneeSyncTargetResult = {
  value: string | null;
  ambiguous: boolean;
  severalAssignees: boolean;
};

/** Kennung eines Google-Kalenders. */
export function googleTargetValue(calendarId: string): string {
  return `google:${calendarId}`;
}

/** Kennung eines CalDAV-Kalenders. */
export function caldavTargetValue(accountId: number, calendarUrl: string): string {
  return `caldav:${accountId}|${calendarUrl}`;
}

/** Kennung eines Outlook-Kalenders. */
export function outlookTargetValue(accountId: number, calendarId: string): string {
  return `outlook:${accountId}|${calendarId}`;
}

/**
 * Zerlegt eine Kennung in ihre Bestandteile.
 *
 * Die CalDAV-URL wird nur am ERSTEN '|' abgetrennt: Ein Pipe-Zeichen ist in
 * einer URL zulässig, und ein Split über alle Vorkommen würde sie abschneiden.
 *
 * @returns null bei unbekanntem Format.
 */
export function parseSyncTargetValue(value: string | null | undefined): SyncTargetValue | null {
  const raw = (value ?? '').trim();
  if (!raw) return { kind: 'local' };

  if (raw.startsWith('google:')) {
    const calendarId = raw.slice('google:'.length);
    return calendarId ? { kind: 'google', calendarId } : null;
  }

  if (raw.startsWith('caldav:')) {
    const rest = raw.slice('caldav:'.length);
    const separator = rest.indexOf('|');
    if (separator < 1) return null;
    const accountId = Number(rest.slice(0, separator));
    const calendarUrl = rest.slice(separator + 1);
    if (!Number.isInteger(accountId) || accountId < 1 || !calendarUrl) return null;
    return { kind: 'caldav', accountId, calendarUrl };
  }

  if (raw.startsWith('outlook:')) {
    const rest = raw.slice('outlook:'.length);
    const separator = rest.indexOf('|');
    if (separator < 1) return null;
    const accountId = Number(rest.slice(0, separator));
    const calendarId = rest.slice(separator + 1);
    if (!Number.isInteger(accountId) || accountId < 1 || !calendarId) return null;
    return { kind: 'outlook', accountId, calendarId };
  }

  return null;
}

/**
 * Baut die Auswahlliste aus der Antwort von /calendar/sync-targets.
 *
 * Labels kommen als Parameter herein, damit dieses Modul ohne i18n auskommt.
 * `current` trägt ein gespeichertes, aber nicht mehr angebotenes Ziel als eigene
 * Option nach: sonst zeigte die Oberfläche "Lokal speichern" an, während in der
 * Datenbank etwas anderes steht.
 *
 * @param targets
 * @param labels
 * @param current
 */
export function buildSyncTargetOptions(targets: SyncTargets | null | undefined, labels: SyncTargetLabels, current = ''): SyncTargetOption[] {
  const options: SyncTargetOption[] = [{ value: SYNC_TARGET_LOCAL, label: labels.local, group: null }];

  for (const cal of targets?.google || []) {
    options.push({
      value: googleTargetValue(cal.id),
      label: cal.summary || cal.id,
      group: labels.google,
    });
  }

  for (const cal of targets?.caldav || []) {
    options.push({
      value: caldavTargetValue(cal.accountId, cal.calendarUrl),
      label: cal.calendarName || cal.calendarUrl,
      group: `${labels.caldav} · ${cal.accountName}`,
    });
  }

  for (const cal of targets?.outlook || []) {
    options.push({
      value: outlookTargetValue(cal.accountId, cal.calendarId),
      label: cal.calendarName || cal.calendarId,
      group: `${labels.outlook ?? 'Outlook'} · ${cal.accountName}`,
    });
  }

  if (current && !options.some((option) => option.value === current)) {
    options.push({ value: current, label: labels.unavailable, group: null });
  }

  return options;
}

/** Die Standard-Personen eines Ziels: die Menge, sonst (aeltere Antwort) die eine Person. */
function defaultSetOf(cal: GoogleSyncTarget | CaldavSyncTarget | null | undefined): number[] {
  if (Array.isArray(cal?.defaultAssigneeUserIds)) {
    return cal.defaultAssigneeUserIds.map(Number).filter((id) => Number.isInteger(id) && id > 0);
  }
  const one = Number(cal?.defaultAssigneeUserId);
  return Number.isInteger(one) && one > 0 ? [one] : [];
}

/**
 * Das Ziel, das ein neuer Termin ueber seine Zuweisung bekommt (#1060, #1897).
 *
 * Die Standard-Personen eines Kalenders (#459) werden hier rueckwaerts gelesen:
 * sind dem Termin GENAU die Personen zugewiesen, die EIN Kalender als Standard
 * nennt, ist das sein Ziel. Ein Termin fuer Anna und Ben geht so in den
 * gemeinsamen Kalender "Zusammen", einer fuer Anna allein in Annas Kalender.
 *
 * - Keine Zuweisung: kein Ziel, still der Standard.
 * - Mehrere Kalender nennen dieselbe Menge: kein Ziel, aber `ambiguous`. Den
 *   ersten zu nehmen hiesse raten, und ein Termin im falschen Kalender faellt
 *   erst auf, wenn ihn jemand dort vermisst.
 * - Mehrere Zugewiesene und kein Kalender mit genau dieser Menge: kein Ziel.
 *   Nennt ein Kalender wenigstens EINE von ihnen, traegt die Antwort
 *   `severalAssignees` (#1332), und der Dialog sagt, warum das Ziel ausbleibt,
 *   statt den Termin still im eigenen Standard des Autors landen zu lassen.
 *   Nennt keiner eine von ihnen, gibt es nichts zu erklaeren.
 * - Nur Google und CalDAV: Apple kennt kein Zielformat, Outlook keine
 *   Standard-Zuweisung.
 *
 * @param targets  Antwort von /calendar/sync-targets
 * @param assigneeIds
 */
export function assigneeSyncTarget(targets: SyncTargets | null | undefined, assigneeIds: Array<number | string> | null | undefined): AssigneeSyncTargetResult {
  // Keine gueltige Id ist niemand - und muss es bleiben: Number(null) ist 0.
  const ids = [...new Set((assigneeIds ?? []).map(Number))].filter((id) => Number.isInteger(id) && id > 0);
  if (!ids.length) return { value: null, ambiguous: false, severalAssignees: false };
  const calendars = [
    ...(targets?.google ?? []).map((cal) => ({ set: defaultSetOf(cal), value: googleTargetValue(cal.id) })),
    ...(targets?.caldav ?? []).map((cal) => ({ set: defaultSetOf(cal), value: caldavTargetValue(cal.accountId, cal.calendarUrl) })),
  ];
  const wanted = new Set(ids);
  const treffer = calendars
    .filter(({ set }) => set.length === wanted.size && set.every((id) => wanted.has(id)))
    .map(({ value }) => value);
  if (treffer.length === 1) return { value: treffer[0], ambiguous: false, severalAssignees: false };
  if (treffer.length > 1) return { value: null, ambiguous: true, severalAssignees: false };
  const severalAssignees = ids.length > 1 && calendars.some(({ set }) => set.some((id) => wanted.has(id)));
  return { value: null, ambiguous: false, severalAssignees };
}

/** Was die Kopie eines Termins ueber den Kalender ihres Originals weiss (#1632). */
export type CopiedEventCalendar = {
  external_source?: string | null;
  subscription_shared?: number | null;
  source_calendar_ref_id?: number | null;
  caldav_account_id?: number | null;
  target_google_calendar_id?: string | null;
  target_caldav_account_id?: number | null;
  target_caldav_calendar_url?: string | null;
  target_outlook_account_id?: number | null;
  target_outlook_calendar_id?: string | null;
};

/**
 * Stammt der Termin aus einem Abo, das nur sein Besitzer sieht? `visibility`
 * sagt es nicht, sie steht bei jedem Abo-Termin auf `all`. Fehlt die Angabe,
 * gilt das Abo als nicht geteilt: die Kopie darf nie weiter reichen.
 */
export function fromUnsharedSubscription(event: { external_source?: string | null; subscription_shared?: number | null }): boolean {
  return event.external_source === 'ics' && event.subscription_shared !== 1;
}

/**
 * Das Ziel, mit dem die Kopie eines Termins aufgeht (#1632): der Kalender des
 * Originals, wenn er unter den schreibbaren Zielen steht. `null` heisst: es gilt
 * die Regel fuer neue Termine - nur fuer einen Termin aus einem geteilten Abo.
 *
 * Zuerst die aufgeloeste Quelle: sie sagt, wo der Termin WIRKLICH liegt, auch
 * wenn er beim Anbieter umgezogen ist und das Zielfeld noch den alten Kalender
 * nennt. Nur ein Termin, der nicht aus Google oder CalDAV stammt (oder keine
 * Quelle kennt), wird ueber seine Zielfelder gelesen.
 *
 * EINE KOPIE REICHT NIE WEITER ALS IHR ORIGINAL, ausser jemand waehlt es: alles
 * andere geht mit "Nur lokal" auf, auch wenn der eigene Standard ein anderer
 * Kalender ist - nur lokal gespeicherte Termine, nicht geteilte Abos, ein Ziel,
 * das gerade nicht angeboten wird, und iCloud (`apple`). Uploads zu Google und
 * CalDAV fragen nicht nach der Sichtbarkeit: eine private Kopie stuende dort fuer
 * alle Leser des Kalenders.
 */
export function copiedSyncTarget(targets: SyncTargets | null | undefined, from: CopiedEventCalendar): string | null {
  // Ein Zielfeld an einem iCloud-Termin ruht: er liegt in iCloud, nicht dort.
  if (fromUnsharedSubscription(from) || from.external_source === 'apple') return SYNC_TARGET_LOCAL;
  const ref = from.source_calendar_ref_id;
  if (ref != null) {
    const google = (targets?.google ?? []).find((cal) => cal.calendarRefId === ref);
    if (google) return googleTargetValue(google.id);
    // Dieselbe URL in zwei Konten teilt sich eine Kalenderzeile: das Konto des
    // Termins entscheidet, und ohne es wird nicht geraten.
    const caldav = (targets?.caldav ?? []).filter((cal) => cal.calendarRefId === ref);
    const own = caldav.find((cal) => cal.accountId === from.caldav_account_id)
      ?? (caldav.length === 1 ? caldav[0] : null);
    if (own) return caldavTargetValue(own.accountId, own.calendarUrl);
    if (from.external_source === 'google' || from.external_source === 'caldav') return SYNC_TARGET_LOCAL;
  }
  const offered = new Set(buildSyncTargetOptions(targets, { local: '', google: '', caldav: '', unavailable: '' }).map((o) => o.value));
  const own = [
    from.target_google_calendar_id && googleTargetValue(from.target_google_calendar_id),
    from.target_caldav_account_id && from.target_caldav_calendar_url
      && caldavTargetValue(from.target_caldav_account_id, from.target_caldav_calendar_url),
    from.target_outlook_account_id && from.target_outlook_calendar_id
      && outlookTargetValue(from.target_outlook_account_id, from.target_outlook_calendar_id),
  ];
  const kept = own.find((value): value is string => Boolean(value) && offered.has(value as string));
  if (kept) return kept;
  return from.external_source === 'ics' ? null : SYNC_TARGET_LOCAL;
}
