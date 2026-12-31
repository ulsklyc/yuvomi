/**
 * Module: the module verdict (phase 2, section B2; until then server/permissions.js)
 * Purpose: what an actor MAY do with a module. The module -> access map of a
 *          session, the modules denied to or hidden from a request, read and write
 *          per module across both axes (role rights and token scopes), the
 *          capability questions, and the refusal for a record someone else
 *          created. What rights exist and how they are stored lives in catalog.ts.
 *          authorize() (B2) answers read, write and receive per module for an actor,
 *          and (C1) whether the actor manages the household.
 *
 * Dependencies: catalog.ts, manage.ts, types.ts, server/scopes.js
 * (none of them loads server/db.js; see actor.ts). The connection is a parameter.
 * Erasable TS syntax only (runs through type stripping, no build).
 */

import { tokenAllows } from '../scopes.js';
import { resolvePermissions } from './catalog.ts';
import { managesHousehold } from './manage.ts';
import type { Database, PermissionUser, ResolvedPermissions } from './catalog.ts';
import type { Actor } from './types.ts';

/** A module -> access map as requireAuth leaves it on a request; null = unrestricted. */
type ModuleAccessInput = Readonly<Record<string, string>> | null | undefined;

/** The request fields read here; requireAuth sets them (server/auth.js). */
export type PermissionRequest = {
  authRole?: string | null;
  authMethod?: string;
  authUserId?: number | null;
  authDeviceId?: number | null;
  authActsAsMember?: boolean;
  // tokenAllows() (scopes.js) takes undefined like null; its JSDoc says `string[]|null`,
  // hence the two casts below.
  authScopes?: readonly string[] | null;
  sessionModuleAccess?: ModuleAccessInput;
  session?: { userId?: number | null } | null;
};

/**
 * Baut die Modul→Access-Map für die /api/v1-Session-Durchsetzung.
 * Nur abweichende (eingeschränkte) Module werden gelistet; fehlt ein Modul,
 * gilt Vollzugriff. Gibt `null` zurück, wenn nichts eingeschränkt ist
 * (Fast-Path: Middleware ohne Arbeit) oder der Nutzer Admin ist.
 * @returns {Record<string,'none'|'read'>|null}
 */
export function buildSessionModuleAccess(
  resolved: { admin: boolean; modules: Readonly<Record<string, string>> } | null | undefined,
): Record<string, 'none' | 'read'> | null {
  if (!resolved || resolved.admin) return null;
  const map: Record<string, 'none' | 'read'> = {};
  let restricted = false;
  for (const [key, access] of Object.entries(resolved.modules)) {
    if (access !== 'write') {
      map[key] = access as 'none' | 'read';
      restricted = true;
    }
  }
  return restricted ? map : null;
}

/**
 * NO MODULE AT ALL, also none this server does not know: what a request gets
 * whose rights could not be read (resolveRequestModuleAccess() in actor.ts,
 * #4197). The map is a deny list, so an empty one would open everything. The
 * key is no module key; both readers below know it, and nothing else reads the map.
 */
const EVERY_MODULE = '*';
export const CLOSED_MODULE_ACCESS: Readonly<Record<string, 'none'>> = Object.freeze({ [EVERY_MODULE]: 'none' });

/** Holds every module, for the callers that ask `has()`. */
class EveryModule extends Set<string> {
  has(): boolean {
    return true;
  }
}

const isClosed = (access: ModuleAccessInput): boolean => access != null && Object.hasOwn(access, EVERY_MODULE);

/**
 * Die Module, die einem Betrachter GANZ entzogen sind — als Set.
 *
 * Eingabe ist `req.sessionModuleAccess`, also genau das, was die Middleware in
 * server/index.js schon aufgelöst hat: null (Admin oder unbeschränkt) oder eine
 * Karte der abweichenden Module. Kein zweiter DB-Zugriff, keine zweite
 * Auflösung — eine zweite Wahrheit über Rechte wäre die teuerste Sorte Fehler.
 *
 * NUR 'none' ZÄHLT, NICHT 'read'. Wer nur lesen darf, darf lesen; ein Filter,
 * der ihm die Daten wegnimmt, hätte aus der Leseberechtigung eine Sperre
 * gemacht.
 *
 * Gedacht für aggregierende Endpunkte, die die Pfad-Middleware nicht abdeckt:
 * /dashboard trägt Inhalte aus einem Dutzend Modulen, sein eigener Pfad löst
 * aber auf das Scope-Modul `dashboard` auf, das gar kein Permissions-Modul ist.
 * Der Guard lässt die Anfrage deshalb immer durch, und das Aussortieren muss in
 * der Route passieren.
 *
 * @param {Record<string,'none'|'read'>|null|undefined} sessionModuleAccess
 * @returns {Set<string>}
 */
export function deniedModules(sessionModuleAccess: ModuleAccessInput): Set<string> {
  const out = isClosed(sessionModuleAccess) ? new EveryModule() : new Set<string>();
  for (const [key, level] of Object.entries(sessionModuleAccess || {})) {
    if (level === 'none') out.add(key);
  }
  return out;
}

/**
 * Was ein aggregierender Endpunkt für DIESE Anfrage auslassen muss — beide
 * Achsen in einem Aufruf.
 *
 * `deniedModules` kennt nur die Rollenachse. Ein API-Token trägt eine zweite
 * Grenze, seine Scopes (`req.authScopes`), und die prüft die Pfad-Middleware
 * ebenfalls nur am ersten Pfadsegment: ein Token mit `search:read` oder
 * `dashboard:read` kam dort durch und bekam Treffer und Kacheln aus Modulen,
 * die seine Scopes gar nicht nennen. Über die Rechte seines Subjekts kam es nie
 * hinaus, über die eigene Allow-Liste schon — und die ist genau für Tokens da,
 * die an einen fremden Client gehen (Discussion #455).
 *
 * `moduleKeys` sind die Module, aus denen der Endpunkt liest: eine Allow-Liste
 * braucht die Menge, gegen die sie prüft. Lesen verlangt `read` (`write`
 * schließt es ein); `authScopes === null` ist ungescopt und nimmt nichts weg.
 *
 * @param {{ sessionModuleAccess?: object|null, authScopes?: string[]|null }} req
 * @param {Iterable<string>} moduleKeys
 * @returns {Set<string>}
 */
export function hiddenModulesFor(req: PermissionRequest, moduleKeys: Iterable<string>): Set<string> {
  const hidden = deniedModules(req.sessionModuleAccess);
  for (const key of moduleKeys) {
    // `has` first: a closed access names no module, and a caller may copy the set.
    if (hidden.has(key) || !tokenAllows(req.authScopes as string[] | null, key, 'read')) hidden.add(key);
  }
  return hidden;
}

/**
 * Darf dieses Credential in diesem Modul SCHREIBEN? Beide Achsen in einem Aufruf.
 *
 * Fuer die Handvoll GET-Routen, die es nur wegen einer Schreibgeste gibt: die
 * Sync-Ziel-Listen fuellen ein Feld im Aufgaben- und im Termindialog, und wer
 * dort nichts speichern darf, braucht die Auswahl nicht - wohl aber traegt sie
 * Kontonamen und Sammlungs-URLs der angebundenen Konten. Der Pfad-Guard in
 * server/index.js verlangt bei GET nur `read` (`requiredAccess`), diese Stellen
 * schulden die haertere Frage deshalb selbst.
 *
 * Gemessen am RECHT, nicht am Kontotyp: ein Wandtablett faellt heraus, weil es
 * nur Leserechte hat, und ein Mitglied mit `tasks: read` aus demselben Grund.
 */
export function mayWriteModule(req: PermissionRequest | null | undefined, moduleKey: string): boolean {
  return tokenAllows(req?.authScopes as string[] | null, moduleKey, 'write')
    && moduleAccessVerdict(req?.sessionModuleAccess, moduleKey, 'write') === MODULE_ACCESS_ALLOW;
}

/**
 * Darf dieses Credential in diesem Modul LESEN? Das Gegenstueck zu
 * `mayWriteModule()`, beide Achsen in einem Aufruf.
 *
 * Fuer jede Stelle, deren Pfad einem Modul gehoert und die Daten eines
 * ANDEREN liest: die Importe zwischen Vorrat und Einkauf, die Kontakt- und
 * Geburtstagsfelder der Split-Kandidaten, Buchungen am Inventar, Vorratszeilen
 * am Rezept, Belege, Geburtstags-Importkandidaten. Der Pfad-Guard in
 * server/index.js misst nur das eigene Modul.
 *
 * EINE REGEL: gebaut auf `hiddenModulesFor()`, damit "lesen darf" und "wird
 * ausgeblendet" nie auseinanderlaufen. Kein Nachbau aus `tokenAllows()` und
 * `deniedModules()` an der Aufrufstelle.
 */
export function mayReadModule(req: PermissionRequest, moduleKey: string): boolean {
  return !hiddenModulesFor(req, [moduleKey]).has(moduleKey);
}

// Urteil der Modulrechte-Prüfung. 'allow' = durchlassen, 'none' = Modul ganz
// gesperrt, 'read-only' = nur Lesen erlaubt, Schreibversuch abgewiesen.
export const MODULE_ACCESS_ALLOW = 'allow';
export const MODULE_ACCESS_DENIED = 'none';
export const MODULE_ACCESS_READ_ONLY = 'read-only';

/**
 * Erlaubt die aufgelöste Modulrechte-Karte diesen Zugriff?
 *
 * DIE Prüfung für jede Oberfläche, die Haushaltsdaten herausgibt — REST wie
 * MCP. Sie stand vorher nur inline in der /api/v1-Middleware, und genau das war
 * der Fehler aus #823: die MCP-Kern-Tools laufen in-process an express vorbei,
 * hatten damit keine Modulprüfung und gaben einem Mitglied mit `tasks: none`
 * die Aufgaben trotzdem heraus. Eine zweite Schreibweise derselben Regel wäre
 * dieselbe Falle noch einmal — deshalb ein Aufruf, kein Nachbau.
 *
 * DENY-Liste, keine Allow-Liste: `null` (Admin/unbeschränkt) und jedes nicht
 * gelistete Modul sind erlaubt. Nur was ausdrücklich eingeschränkt wurde, wird
 * abgewiesen.
 *
 * @param {Record<string,'none'|'read'>|null|undefined} sessionModuleAccess
 * @param {string|null} moduleKey - Scope-Modulschlüssel (scopes.js)
 * @param {'read'|'write'} access
 * @returns {'allow'|'none'|'read-only'}
 */
export function moduleAccessVerdict(
  sessionModuleAccess: ModuleAccessInput,
  moduleKey: string | null | undefined,
  access: string,
): 'allow' | 'none' | 'read-only' {
  if (!sessionModuleAccess) return MODULE_ACCESS_ALLOW;
  if (isClosed(sessionModuleAccess)) return MODULE_ACCESS_DENIED;
  if (!moduleKey || !(moduleKey in sessionModuleAccess)) return MODULE_ACCESS_ALLOW;
  const level = sessionModuleAccess[moduleKey];
  if (level === 'none') return MODULE_ACCESS_DENIED;
  if (level === 'read' && access === 'write') return MODULE_ACCESS_READ_ONLY;
  return MODULE_ACCESS_ALLOW;
}

type Action = 'read' | 'write' | 'manage' | 'administer' | 'appoint' | 'receive';
type Verdict = Readonly<{ allowed: boolean; reason: string | null }>;
type Resource = { module: string } | { household: true };

const NO_ACTOR: Verdict = Object.freeze({ allowed: false, reason: 'no_actor' });
const ALLOWED: Verdict = Object.freeze({ allowed: true, reason: null });
const SCOPE: Verdict = Object.freeze({ allowed: false, reason: 'scope' });
const MODULE_NONE: Verdict = Object.freeze({ allowed: false, reason: 'module_none' });
const MODULE_READ_ONLY: Verdict = Object.freeze({ allowed: false, reason: 'module_read_only' });
const GUEST: Verdict = Object.freeze({ allowed: false, reason: 'guest' });
const ADMIN_REQUIRED: Verdict = Object.freeze({ allowed: false, reason: 'admin_required' });
const DEVICE_CREDENTIAL: Verdict = Object.freeze({ allowed: false, reason: 'device_credential' });
const BROWSER_SESSION: Verdict = Object.freeze({ allowed: false, reason: 'browser_session_required' });

/**
 * May this actor read, write or receive from this module? The ONE answer to the
 * module question (phase 2, section B2); before B2 it stood in MCP's toolAllowed,
 * in the delivery and the feeds (deniedModules() of the recipient) and in seven
 * reminder sources that compared the resolved module level with 'none' themselves.
 *
 *   - `actor == null` (an account that does not exist any more): nothing.
 *   - 'read' / 'write': first the token scopes, then the module rights - both must
 *     agree. A scope can only narrow the rights, never widen them.
 *   - 'receive': a message, a feed, a push. Allowed unless the module is denied
 *     entirely (`none`); `read` is enough - whoever may read a module may hear
 *     from it. NO token scopes: a scope belongs to a request, and a delivery is
 *     not one (see withoutModulesDeniedToRecipient() in
 *     services/reminder-origins.js). An admin (`moduleAccess: null`) receives
 *     everything - unless the account is a split guest: a guest (`kind: 'guest'`,
 *     see actorForUser()) receives nothing from any module, whatever its matrix
 *     rights or its role say. Only `receive` asks the kind: `read` and `write` of
 *     a request actor stay with the guest gate in server/index.js.
 *
 * mayReceiveFeed() below adds the one rule a feed has on top of `receive`.
 *
 * The channel rules of /mcp (a display or an unresolved actor reaches no tool, a
 * guest no core tool) are not module verdicts; they stay in toolAllowed.
 *
 * 'manage' on `{ household: true }` (C1) is the admin question: may this actor
 * manage the household? Yes for the role `admin` (managesHousehold() in
 * manage.ts, the one rule). No otherwise, with the reason `device_credential`
 * when the actor is a signed-in device - requireAuth makes an admin's device a
 * member, and the person may be an admin, only not from this device - and
 * `admin_required` for everyone else. `actor == null`: `no_actor`.
 *
 * 'administer' on `{ household: true }` is 'manage' plus one condition: the
 * credential carries no scopes. Scopes name modules, not the administration that
 * lives under them, so a scoped token of an admin gets the reason `scope`. The
 * gate of the settings routes asks it (requireAdmin); a rule about the data of a
 * module (someone else's locked task, a paid visit) stays with 'manage'.
 *
 * 'appoint' on `{ household: true }` is 'administer' plus one condition: the
 * actor is a person signed in with a browser session (`kind: 'session'`). A token
 * is a full access to the DATA, but what it could reach here would outlive its
 * revocation: an administrator account, the sign-in of one, the mail server its
 * reset links travel over, the whole database put back, the database key. An
 * administrator with any other credential gets `browser_session_required`.
 *
 * 'manage', 'administer' and 'appoint' on a module, any other action on the household and
 * any other resource throw, so nobody uses them silently.
 */
export function authorize(actor: Actor | null, action: Action, resource: Resource): Verdict {
  if (action === 'manage' || action === 'administer' || action === 'appoint') {
    if ((resource as { household?: unknown } | null)?.household !== true) notImplemented(action, resource);
    if (actor == null) return NO_ACTOR;
    if (!managesHousehold(actor.role)) return actor.deviceId != null ? DEVICE_CREDENTIAL : ADMIN_REQUIRED;
    if (action !== 'manage' && actor.scopes != null) return SCOPE;
    return action === 'appoint' && actor.kind !== 'session' ? BROWSER_SESSION : ALLOWED;
  }
  const key = (resource as { module?: unknown } | null)?.module;
  if (typeof key !== 'string') notImplemented(action, resource);
  if (actor == null) return NO_ACTOR;
  if (action === 'receive') {
    if (actor.kind === 'guest') return GUEST;
    return moduleAccessVerdict(actor.moduleAccess, key, 'read') === MODULE_ACCESS_DENIED ? MODULE_NONE : ALLOWED;
  }
  if (action !== 'read' && action !== 'write') {
    throw new Error(`authorize: action ${String(action)} is not implemented in B2`);
  }
  // Cast as in hiddenModulesFor(): tokenAllows() only reads the list.
  if (!tokenAllows(actor.scopes as string[] | null, key, action)) return SCOPE;
  const verdict = moduleAccessVerdict(actor.moduleAccess, key, action);
  if (verdict === MODULE_ACCESS_ALLOW) return ALLOWED;
  return verdict === MODULE_ACCESS_DENIED ? MODULE_NONE : MODULE_READ_ONLY;
}

function notImplemented(action: string, resource: unknown): never {
  throw new Error(`authorize: ${action} on ${JSON.stringify(resource)} is not implemented in B2`);
}

/**
 * May this actor's personal feed token (the ICS feeds in server/index.js) carry
 * the module's content? `receive`, and on top of it: a display account gets no
 * feed at all. A display reads the calendar on its wall through its scope list,
 * but a feed token is a subscription that leaves the house - the app offers a
 * display no way to mint one, and its feed stays the empty calendar, as for an
 * account without the module. A guest is already refused by `receive`.
 */
export function mayReceiveFeed(actor: Actor | null, moduleKey: string): boolean {
  if (actor == null || actor.kind === 'display') return false;
  return authorize(actor, 'receive', { module: moduleKey }).allowed;
}

/**
 * Nur-Lese-Payload für Clients (/auth/me, /login): die aufgelösten Maps plus
 * Admin-Flag. Der Client blendet damit Nav-Einträge, Settings-Ziele und
 * Dashboard-Widgets aus — die verbindliche Durchsetzung bleibt serverseitig.
 */
export function clientPermissions(
  database: Database,
  user: PermissionUser | null | undefined,
  { isDisplay = false }: { isDisplay?: boolean } = {},
): ResolvedPermissions {
  const { admin, modules, widgets, capabilities } = resolvePermissions(database, user, { isDisplay });
  return { admin, modules, widgets, capabilities };
}

/**
 * Darf diese Anfrage die Capability nutzen? Admin immer; sonst die Aufloesung
 * des Subjekts (Rollenprofil, Mitglied-Zeilen) - dieselbe wie im Rechte-Blatt.
 * Ohne aufloesbares Subjekt: nein. Fuer Felder, die eine Antwort WEGLAESST,
 * ist "im Zweifel weglassen" die sichere Seite.
 */
export function requestHasCapability(database: Database, req: PermissionRequest | null | undefined, key: string): boolean {
  if (!req) return false;
  // The admin rule on the request's role; no actor is built here (manage.ts).
  if (managesHousehold(requestRole(req))) return true;
  const id = req.authUserId ?? req.session?.userId;
  if (id == null) return false;
  return userHasCapability(database, id, key, {
    isDisplay: req.authMethod === 'display',
    actingAsMember: requestActsAsMember(req),
  });
}

/**
 * Does this request act as a member, whatever role its account has (#4174)? Yes
 * with the marker `authActsAsMember`, set for a signed-in device (requireAuth)
 * and for a connected AI app (server/oauth/access.ts). A device id without the
 * marker counts as well: the answer that takes
 * rights away is the safe one. Every place that resolves a role for a request
 * asks here; `authDeviceId` itself answers only what is about the device.
 * A wall display is not meant: `authMethod === 'display'` has its own rule.
 */
export function requestActsAsMember(
  req: Pick<PermissionRequest, 'authActsAsMember' | 'authDeviceId'> | null | undefined,
): boolean {
  return Boolean(req?.authActsAsMember) || req?.authDeviceId != null;
}

/** The role that counts in this request: `authRole`, but never `admin` when it acts as a member. */
export function requestRole(
  req: Pick<PermissionRequest, 'authRole' | 'authActsAsMember' | 'authDeviceId'>,
): string | null | undefined {
  return managesHousehold(req.authRole) && requestActsAsMember(req) ? 'member' : req.authRole;
}

/**
 * Die Rolle, mit der ein Konto in DIESER Anfrage aufgeloest wird. Ein Admin ist
 * auf einem angemeldeten Geraet ein Mitglied (`requestActsAsMember()`) -
 * auch dort, wo eine Regel die Zeile aus `users` liest statt `req.authRole`.
 * Sonst behielte ein verlorenes Telefon ueber die Rechte-Aufloesung, was ihm
 * `isAdminRequest()` eben genommen hat.
 */
export function userForRequest<User extends object>(req: PermissionRequest | null | undefined, user: User): User {
  return requestActsAsMember(req) && user ? { ...user, role: 'member' } : user;
}

/**
 * Darf das Konto die Capability nutzen - ohne Anfrage, aus der gespeicherten
 * Rolle und den Rechte-Zeilen? Admin immer, ein unbekanntes Konto nie. Die
 * Frage hinter `requestHasCapability()`, und die, die ein Nachtrag ueber ein
 * ANDERES Konto stellt als das anfragende (Zahlungsaufgaben,
 * services/payment-task-audience.js). Eine Migration ruft sie NIE auf: die
 * friert ihre Regel ein (Migration 250 in server/db.js).
 */
export function userHasCapability(
  database: Database,
  userId: number | null | undefined,
  key: string,
  { isDisplay = false, actingAsMember = false }: { isDisplay?: boolean; actingAsMember?: boolean } = {},
): boolean {
  if (userId == null) return false;
  const row = database.prepare('SELECT id, role, family_role FROM users WHERE id = ?').get(userId) as
    | { id: number; role: string; family_role: string | null }
    | undefined;
  if (!row) return false;
  const user = actingAsMember ? { ...row, role: 'member' } : row;
  if (managesHousehold(user.role)) return true;
  return resolvePermissions(database, user, { isDisplay }).capabilities[key] === 'allow';
}

/**
 * Darf diese Anfrage einen Datensatz AENDERN oder LOESCHEN (R23, D5)?
 *
 * `own` sagt der Aufrufer, weil "eigen" je Modul etwas anderes heisst: die
 * Notiz und der Gegenstand, die ich angelegt habe; im Kalender zusaetzlich der
 * Termin, dem ich zugewiesen bin. Eigenes immer; Fremdes nur mit der
 * Capability des Moduls. Das Modulrecht selbst (`read` = gar nicht schreiben)
 * prueft weiter die Pfad-Middleware, diese Frage kommt danach.
 *
 * EINE Stelle fuer REST, API-Tokens und die MCP-Bruecke: `call_api_operation`
 * laeuft per Loopback durch dieselben Routen, und `requestHasCapability()`
 * liest das Subjekt aus `req.authUserId` wie aus der Sitzung.
 */
export function mayChangeRecord(
  database: Database,
  req: PermissionRequest | null | undefined,
  capabilityKey: string,
  own: unknown,
): boolean {
  if (own) return true;
  return requestHasCapability(database, req, capabilityKey);
}

/** Die Absage zu `mayChangeRecord()`: 403 mit festem Grund, den die Oberflaeche benennt. */
export function sendNotOwner<Sent>(res: { status(code: number): { json(body: unknown): Sent } }): Sent {
  return res.status(403).json({
    error: 'You can only change entries you created.',
    code: 403,
    reason: 'not_owner',
  });
}
