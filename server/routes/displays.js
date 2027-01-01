/**
 * Modul: Display-Konten (Routen, #1208)
 * Zweck: Ein Administrator legt ein Wandtablett an, stellt ihm einen
 *        Kopplungscode aus und widerruft sein Geraet. Das Tablett selbst hat
 *        genau eine Route: den Tausch des Codes gegen sein Credential.
 * Abhaengigkeiten: express, server/db.js (synchron), services/display-accounts.js
 *
 * DREI ROUTER IN EINER DATEI, WEIL SIE VERSCHIEDEN TIEF HAENGEN. Alles, was ein
 * Mensch tut, haengt hinter `requireAuth` und `requireAdmin`. Der Tausch haengt
 * DAVOR, denn ein frisch aufgehaengtes Tablett hat noch nichts, womit es sich
 * ausweisen koennte - genau wie `/auth/login`. Die beiden in einer Datei zu
 * halten und in server/index.js an drei Stellen zu montieren macht diesen
 * Unterschied sichtbar, statt ihn in zwei Dateien zu verstecken.
 *
 * Der dritte kam mit #1209 dazu: die Personenliste, aus der ein gekoppeltes
 * Tablett waehlt, fuer wen es handelt. Sie haengt hinter `requireAuth`, aber
 * NICHT hinter `requireAdmin` - ein Display ist ein Mitglied ohne Adminrecht,
 * und es ist der einzige Aufrufer, den sie hat.
 */

import { normalizeDisplayDeviceSettings, parseDisplayDeviceSettings } from '../../public/shared/display-device-settings.ts';
import crypto from 'node:crypto';
import express from 'express';
import rateLimit from 'express-rate-limit';
import * as db from '../db.js';
import { withTx } from '../db/tx.ts';
import { createLogger } from '../logger.js';
import { requireAdmin } from '../middleware/require-admin.js';
import { validateRequest } from '../api/validate-request.ts';
import { householdMemberSql, memberOrderSql, memberPositionSql } from '../services/household-members.js';
import { resolvePermissions } from '../authorize/index.ts';
import { DISPLAY_AREA_MODULES } from '../display-scopes.js';
import { isEnrolled } from '../services/rewards.js';
import { hasCustomOverview, readDisplayOverview, writeDisplayOverview } from '../settings/registry.ts';
import { CURRENT_ONBOARDING_VERSION, LEGACY_SESSION_COOKIE, SESSION_COOKIE } from '../auth.js';
import {
  DISPLAY_COOKIE,
  DISPLAY_PASSWORD_SENTINEL,
  displayCookieOptions,
  issuePairingCode,
  listDisplayDevices,
  pairingCodeIsOpen,
  redeemPairingCode,
  removeRevokedDisplayDevice,
  revokeDisplayDevice,
} from '../services/display-accounts.js';

const log = createLogger('Displays');

/**
 * Der Limiter des Tauschs. Der Kopplungscode ist kurz genug, um ihn abzutippen,
 * also kurz genug, um ihn zu raten - 10 Stellen aus 25 Zeichen sind rund 46 Bit,
 * aber nur zusammen mit einer Grenze fuer Versuche. Ohne sie waere die kurze
 * Gueltigkeit das einzige Hindernis, und 15 Minuten sind viele Versuche.
 *
 * `skipSuccessfulRequests` steht hier NICHT: anders als beim Login zaehlt jeder
 * Versuch. Ein geglueckter Tausch verbraucht den Code ohnehin, es gibt also
 * nichts, was ein Erfolg noch freischalten muesste.
 */
const pairingLimiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS, 10) || 60_000,
  max: parseInt(process.env.RATE_LIMIT_MAX_ATTEMPTS, 10) || 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many pairing attempts. Please wait a moment.', code: 429 },
});

// --------------------------------------------------------
// Der oeffentliche Router: genau eine Route, vor requireAuth montiert.
// --------------------------------------------------------
export const pairingRouter = express.Router();

/**
 * POST /api/v1/displays/pair
 * Body: { code, label? }  ->  setzt das Credential als httpOnly-Cookie.
 *
 * DAS CREDENTIAL GEHT NUR ALS COOKIE RAUS, NIE IN DEN RUMPF. Ein Wert, den der
 * Server selbst setzt und der Browser selbst mitschickt, kommt an kein Skript
 * auf der Seite - und damit auch an keines, das eine Erweiterung oder ein
 * fremdes Snippet dort einschleust. Es gibt keinen zweiten Empfaenger, der ihn
 * lesen muesste: die App auf dem Tablett benutzt ihn, sie verwahrt ihn nicht.
 *
 * EINE ABSAGE FUER DREI FAELLE. Unbekannt, abgelaufen, schon benutzt - alle
 * antworten gleich. Wer raet, soll nicht erfahren, ob er nah dran war.
 */
//
// validateRequest() (#2810) steht HINTER dem Limiter: ein Rumpf ausserhalb des
// Schemas zaehlt als Versuch wie jeder andere. Und VOR dem Zerstoeren der
// Sitzung unten: ein solches 400 laesst die Sitzung stehen, es ist kein
// Kopplungsversuch.
pairingRouter.post('/pair', pairingLimiter, validateRequest(), (req, res, /** @type {(err?: unknown) => void} */ next) => {
  // DIE SITZUNG STIRBT ZUERST, VOR DEM EINLOESEN - UND DAS IST DIE TEURE
  // REIHENFOLGE, ABER DIE RICHTIGE.
  //
  // Warum sie ueberhaupt sterben muss: gekoppelt wird fast immer aus einem
  // angemeldeten Browser heraus - jemand haengt das Tablett auf, meldet sich
  // an, holt sich den Code aus den Einstellungen. Bliebe `yuvomi.sid` daneben
  // liegen, waere es ein schlafender Zweitschluessel: `requireAuth` bevorzugt
  // zwar das Display, aber sobald das Credential faellt (Widerruf, Loeschen),
  // raeumt derselbe Zweig das tote Cookie weg, und der naechste Request findet
  // die alte Sitzung mit den VOLLEN Rechten dieser Person. Ein Widerruf, der
  // das Tablett offener zuruecklaesst als vorher, ist das Gegenteil dessen,
  // was der Knopf verspricht.
  //
  // Warum VOR dem Einloesen: `redeemPairingCode()` ist unumkehrbar. Es
  // verbrennt den Code, legt das Geraet an und widerruft das bisherige Geraet
  // desselben Displays. Scheiterte danach das Zerstoeren, stuende die Route vor
  // der Wahl, entweder den Zweitschluessel liegen zu lassen oder mit 500 zu
  // antworten - und im zweiten Fall waere der Code verbraucht, das Tablett ohne
  // Cookie und ein vorher gekoppeltes Geraet bereits widerrufen. Ein Fehlschlag
  // wuerde die Kopplung also nicht nur verhindern, sondern den Zustand
  // ZERSTOEREN. Zuerst zerstoeren kostet dagegen nichts, was nicht ohnehin weg
  // soll.
  //
  // GEFRAGT WIRD DER CODE VORHER, ohne ihn zu verbrauchen: ein falscher Code
  // beendet keine Sitzung und raeumt kein Cookie ab. Sonst koennte eine fremde
  // Seite mit einem Formular abmelden - das Sitzungscookie schickt der Browser
  // dabei nicht mit, das Loeschen in der Antwort nimmt er aber an.
  //
  // EIN UNERWARTETER FEHLER GEHT PER next() AN DEN ZENTRALEN HANDLER (#2810),
  // NICHT PER throw: `redeem` laeuft auch im Callback des Session-Stores, und
  // ein Wurf dort erreichte Express nicht - der Store faengt ihn und ruft den
  // Callback ein zweites Mal, dann mit Fehler.
  const redeem = () => {
    try {
      const paired = redeemPairingCode(db.get(), req.body?.code, {
        label: typeof req.body?.label === 'string' ? req.body.label.slice(0, 120).trim() || null : null,
      });
      if (!paired) {
        return res.status(400).json({ error: 'This pairing code is not valid.', code: 400 });
      }
      // Die Laufzeit steht in `displayCookieOptions()` - dieselbe Quelle, aus
      // der `requireAuth` nachdatiert.
      res.cookie(DISPLAY_COOKIE, paired.token, displayCookieOptions());
      return res.status(201).json({ data: { paired: true } });
    } catch (err) {
      return next(err);
    }
  };

  if (!pairingCodeIsOpen(db.get(), req.body?.code)) {
    return res.status(400).json({ error: 'This pairing code is not valid.', code: 400 });
  }
  if (typeof req.session?.destroy !== 'function') return redeem();
  return req.session.destroy((err) => {
    // Ein Store, der nicht loeschen kann, darf hier NICHT durchwinken: der
    // Zweitschluessel bliebe genau dann liegen, wenn niemand hinsieht. Jetzt
    // kostet die Absage nichts - der Code ist noch unbenutzt und gilt weiter.
    if (err) {
      log.error('POST /pair session destroy failed:', err);
      return res.status(500).json({ error: 'Internal server error.', code: 500 });
    }
    res.clearCookie(SESSION_COOKIE);
    res.clearCookie(LEGACY_SESSION_COOKIE);
    return redeem();
  });
});

// --------------------------------------------------------
// Der Personen-Router: hinter requireAuth, aber NICHT hinter requireAdmin.
// Genau eine Route, und nur ein gekoppeltes Display darf sie (#1209).
// --------------------------------------------------------
export const peopleRouter = express.Router();

/**
 * Die Personen, fuer die dieses Tablett handeln darf - die Fuellung des
 * Pickers.
 *
 * AN DIE NAMEN KAEME DAS TABLETT AUCH OHNE DIESE ROUTE - das ist wichtig,
 * sonst rechtfertigt sie sich mit etwas, das nicht stimmt. `/tasks/meta/options`
 * liegt in seinem Scope und liefert Mitglieder samt Namen und Farbe schon
 * heute. Was dort fehlt, ist die Rechtelage, und ohne sie zeigt der Picker
 * jedes Mitglied und laesst die Absage an die Wand: ein Kind ohne Schreibrecht
 * auf Aufgaben bekaeme eine 403, die dort draussen wie ein kaputtes Geraet
 * aussieht. Fuer die Einloesung sagt `/tasks/meta/options` ohnehin nichts.
 *
 * WARUM NICHT `/family/members`, die naheliegende zweite Quelle. Sie zieht
 * dasselbe Mitglieder-Praedikat, liefert aber Telefonnummer, E-Mail-Adresse und
 * Geburtsdatum jedes Mitglieds gleich mit. Ein Tablett haengt oeffentlich in
 * der Kueche; wer daran vorbeigeht, hat die Antwort. Dieselbe Ueberlegung, die
 * `DISPLAY_PREFERENCE_KEYS` zu einer Allowlist gemacht hat, gilt hier fuer die
 * Spaltenliste: Name, Farbe, Bild. Mehr braucht ein Knopf mit einem Gesicht
 * darauf nicht.
 *
 * WARUM DIE ANTWORT SAGT, WER WAS DARF. Die
 * Auswahl soll niemanden zeigen, den die Route hinterher ablehnt, und
 * niemanden verbergen, den sie akzeptiert - so steht es schon ueber
 * `isHouseholdMember` in services/household-members.js. Ohne die beiden
 * Flaggen zeigte der Picker jedes Mitglied, und ein Kind ohne Schreibrecht auf
 * Aufgaben bekaeme an der Wand eine 403, die aussieht wie ein kaputtes Geraet.
 * Die Flaggen folgen DERSELBEN Quelle wie die Absage in
 * services/display-acting.js: `resolvePermissions`, nicht eine zweite Liste.
 *
 * `can_redeem` traegt zusaetzlich die Teilnahme am Belohnungssystem
 * (`isEnrolled`): wer nicht teilnimmt, hat keinen Punktestand, und ein Antrag
 * fuer ihn endet an derselben Stelle wie fuer das Tablett selbst.
 */
peopleRouter.get('/people', validateRequest(), (req, res) => {
  // NUR EIN DISPLAY. Ein Mensch hat `/family/members`, und diese Antwort
  // traegt display-eigene Felder, die anderswo nichts bedeuten. Die Absage
  // ist 403 und nicht 404: den Pfad gibt es, er ist nur nicht fuer diesen
  // Aufrufer.
  if (req.authMethod !== 'display') {
    return res.status(403).json({ error: 'This route is for paired displays.', code: 403, reason: 'display_only' });
  }
  const d = db.get();
  const rows = d.prepare(`
    SELECT u.id, u.display_name, u.avatar_color, u.avatar_data, u.role, u.family_role,
           ${memberPositionSql('u')} AS sort_order
    FROM users u
    WHERE ${householdMemberSql('u')}
    ORDER BY ${memberOrderSql('u')}
  `).all();
  const data = rows.map((row) => {
    const { admin, modules } = resolvePermissions(d, row);
    return {
      id: row.id,
      display_name: row.display_name,
      avatar_color: row.avatar_color,
      avatar_data: row.avatar_data,
      can_tick_off: admin || modules.tasks === 'write',
      can_redeem: (admin || modules.rewards === 'write') && isEnrolled(d, row.id),
    };
  });
  res.json({ data });
});

// --------------------------------------------------------
// Der Administrator-Router: hinter requireAuth montiert.
// --------------------------------------------------------
const router = express.Router();

/** Jede Route hier ist Administratorensache - ein Display anzulegen heisst,
 *  einem Geraet dauerhaft Zugang zum Haushalt zu geben. Das Gate steht vor
 *  validateRequest() jeder Route (#2810): ein Mitglied bekommt 403, nie ein
 *  400, das Felder nennt. Ein unerwarteter Fehler in einer Route dieser Datei
 *  geht an den zentralen Fehlerhandler (#2810). */
router.use(requireAdmin);

/**
 * Die Liste der Displays, je mit ihren Geraeten.
 *
 * DIESE LISTE GEHT BEWUSST NICHT DURCH DAS MITGLIEDER-PRAEDIKAT - sie ist sein
 * Gegenstueck: sie zeigt genau die Konten, die das Praedikat ausschliesst. Der
 * Guard `test:household-member-guard` fuehrt sie deshalb in seiner
 * Ausnahmekarte, mit genau dieser Begruendung.
 *
 * UND DESHALB STEHT `users` HIER IN DER FROM-ZEILE, nicht im JOIN. Beide
 * Schreibweisen liefern dasselbe, aber der Guard liest kein SQL, er sucht
 * `FROM users` - eine Liste, die ueber einen JOIN an ihre Personen kommt, sieht
 * er gar nicht erst (so steht es in seinen Grenzen). Sie waere damit still
 * erlaubt gewesen, ohne Eintrag und ohne Begruendung. Eine Ausnahme, die
 * niemand sieht, ist keine Ausnahme, sondern ein Loch.
 */
router.get('/', validateRequest(), (_req, res) => {
  const database = db.get();
  const rows = database.prepare(`
    SELECT u.id, u.display_name, u.avatar_color, da.created_at, da.show_screensaver, da.device_settings
      FROM users u
      JOIN display_accounts da ON da.user_id = u.id
     ORDER BY u.display_name
  `).all();
  const data = rows.map((row) => ({
    ...row,
    show_screensaver: row.show_screensaver === 1,
    device_settings: parseDisplayDeviceSettings(row.device_settings),
    has_custom_overview: hasCustomOverview(database, row.id),
    devices: listDisplayDevices(database, row.id),
  }));
  // `area_modules` steht NEBEN der Liste, nicht in jedem Eintrag: es ist eine
  // Tatsache ueber Displays, nicht ueber dieses eine (#1808).
  return res.json({ data, area_modules: DISPLAY_AREA_MODULES });
});

/**
 * Ein Display anlegen. Body: { display_name }
 *
 * DAS KONTO ENTSTEHT HIER UND NIRGENDWO SONST. Es waere verlockend gewesen, ein
 * bestehendes Konto zu einem Display zu ERKLAEREN, und genau das darf nicht
 * gehen: aus einem Menschen wuerde ein Geraet, seine Aufgaben und Punkte
 * verschwaenden aus jeder Liste, und sein Passwort verloere lautlos seine
 * Wirkung. Ein Display ist von Anfang an eines.
 *
 * `password_hash` traegt den Platzhalter aus dem Dienst, weil die Spalte NOT
 * NULL ist und "dieses Konto hat kein Passwort" in diesem Schema schon einmal
 * so beantwortet wurde (SSO-Konten, `$oidc$`).
 */
router.post('/', validateRequest(), (req, res) => {
  const displayName = String(req.body?.display_name || '').trim();
  if (!displayName || displayName.length > 128) {
    return res.status(400).json({ error: 'A display name is required.', code: 400 });
  }

  let userId = null;
  withTx(db.get(), () => {
    // Der Benutzername ist technisch und taucht nirgends auf: ein Display
    // meldet sich nie an. Er muss nur eindeutig sein, und die UNIQUE-Spalte
    // haelt das - ein Zaehler waere eine zweite Buchfuehrung darueber.
    // `randomUUID` und NICHT `Math.random()`: der Name ist zwar kein
    // Geheimnis, aber er steht in der `users`-Tabelle neben Konten, deren
    // Namen es sind, und CodeQL urteilt ueber den Kontext, nicht ueber die
    // Absicht (Alert 89). Eine kryptographische Quelle kostet hier nichts.
    const username = `display-${crypto.randomUUID()}`;
    // `onboarding_version` auf den aktuellen Stand: die Begruessungstour ist
    // fuer einen Menschen gedacht, der die App kennenlernt. An der Kuechenwand
    // stuende sie als Dialog vor dem Kalender, und niemand haette den Auftrag,
    // sie wegzutippen (im Browser gesehen, bevor diese Zeile stand).
    const ins = db.get().prepare(`
      INSERT INTO users (username, display_name, password_hash, role, family_role, onboarding_version)
      VALUES (?, ?, ?, 'member', 'other', ?)
    `).run(username, displayName, DISPLAY_PASSWORD_SENTINEL, CURRENT_ONBOARDING_VERSION);
    userId = Number(ins.lastInsertRowid);
    db.get().prepare('INSERT INTO display_accounts (user_id, created_by) VALUES (?, ?)')
      .run(userId, req.authUserId || null);
  });

  return res.status(201).json({ data: { id: userId, display_name: displayName, show_screensaver: false, device_settings: null, devices: [] } });
});

/**
 * Central display options (#1766, #2436).
 * Body: { show_screensaver?: boolean, device_settings?: { night_from, night_until, idle_seconds, show_clock, cover_photo, night_only? } }
 *
 * DIE WAHL TRIFFT EIN ADMINISTRATOR, NICHT DAS TABLETT. Ein Display aendert
 * keine Einstellungen; diese Route liegt hinter `requireAdmin` wie alles hier,
 * und das Tablett selbst erreicht sie nicht (sie steht in keiner seiner
 * Listen). Wirksam ist sie beim naechsten Request des Tabletts: das Gate liest
 * die Spalte bei jedem Zugriff mit dem Credential. Nur ein echter Boolean -
 * ein String "false" waere sonst wahr.
 */
router.patch('/:id', validateRequest(), (req, res) => {
  // `Invalid id.` stays: the schema's integer lets a digit run through whose
  // number is not finite (400 nines), Number.isInteger does not.
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid id.', code: 400 });
  // The schema (#2810) requires show_screensaver or device_settings and types
  // show_screensaver as a boolean: one of the two is always here, and the
  // boolean is a real one. Equal night hours (a rule across two fields) stay
  // normalizeDisplayDeviceSettings()'s `Invalid device_settings.`.
  const body = req.body || {};
  const hasScreensaver = Object.hasOwn(body, 'show_screensaver');
  const hasSettings = Object.hasOwn(body, 'device_settings');
  const settings = hasSettings ? normalizeDisplayDeviceSettings(body.device_settings) : null;
  if (hasSettings && !settings) return res.status(400).json({ error: 'Invalid device_settings.', code: 400 });
  const fields = []; const values = []; const data = { id };
  if (hasScreensaver) {
    fields.push('show_screensaver = ?'); values.push(body.show_screensaver ? 1 : 0);
    data.show_screensaver = body.show_screensaver;
  }
  if (hasSettings) {
    fields.push('device_settings = ?'); values.push(JSON.stringify(settings)); data.device_settings = settings;
  }
  const result = db.get().prepare(`UPDATE display_accounts SET ${fields.join(', ')} WHERE user_id = ?`).run(...values, id);
  if (result.changes === 0) return res.status(404).json({ error: 'Display not found.', code: 404, reason: 'displays_display_not_found' });
  return res.json({ data });
});

/** @param {any} database @param {number} id */
function loadDisplayRow(database, id) {
  return database.prepare(`
    SELECT u.id, u.display_name, u.role, u.family_role
      FROM users u
      JOIN display_accounts da ON da.user_id = u.id
     WHERE u.id = ?
  `).get(id);
}

/** @param {any} database @param {any} row */
function displayOverviewPayload(database, row) {
  return {
    id: row.id,
    display_name: row.display_name,
    ...readDisplayOverview(database, row.id),
    permissions: resolvePermissions(database, row, { isDisplay: true }),
  };
}

/**
 * Read a paired display's effective overview arrangement and the permissions
 * used to decide which tiles it may display (#1833).
 */
router.get('/:id/overview', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid id.', code: 400 });
  const database = db.get();
  const row = loadDisplayRow(database, id);
  if (!row) return res.status(404).json({ error: 'Display not found.', code: 404, reason: 'displays_display_not_found' });
  return res.json({ data: displayOverviewPayload(database, row) });
});

/**
 * Save or reset a paired display's own overview arrangement (#1833).
 * Accepts `{ dashboard_widgets?, dashboard_today_glance? }`; `null` removes
 * the per-display key so the display follows the household default again.
 */
router.put('/:id/overview', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid id.', code: 400 });
  const database = db.get();
  const row = loadDisplayRow(database, id);
  if (!row) return res.status(404).json({ error: 'Display not found.', code: 404, reason: 'displays_display_not_found' });
  const refusal = withTx(database, () => writeDisplayOverview(database, id, req.body || {}));
  if (refusal?.kind === 'invalid') return res.status(400).json({ error: refusal.message, code: 400 });
  return res.json({ data: displayOverviewPayload(database, row) });
});

/** Ein Display samt Geraeten entfernen. Die users-Zeile geht mit; die
 *  Nebentabellen haengen per ON DELETE CASCADE daran. */
router.delete('/:id', validateRequest(), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid id.', code: 400 });
  const database = db.get();
  const row = database.prepare('SELECT 1 FROM display_accounts WHERE user_id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Display not found.', code: 404, reason: 'displays_display_not_found' });
  withTx(database, () => {
    database.prepare("DELETE FROM sync_config WHERE key LIKE '%:user:' || ?").run(String(id));
    database.prepare('DELETE FROM users WHERE id = ?').run(id);
  });
  return res.json({ data: { id, deleted: true } });
});

/**
 * Einen Kopplungscode ausstellen. Der Klartext steht in DIESER Antwort und
 * danach nirgends mehr - dieselbe Regel wie beim API-Token.
 */
router.post('/:id/pairing-code', validateRequest(), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid id.', code: 400 });
  const database = db.get();
  const row = database.prepare('SELECT 1 FROM display_accounts WHERE user_id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Display not found.', code: 404, reason: 'displays_display_not_found' });

  const { code, expiresAt } = issuePairingCode(database, id, req.authUserId || null);
  return res.status(201).json({ data: { code, expires_at: expiresAt } });
});

/**
 * Ein Geraet widerrufen. Der Weg des Displays endet damit beim naechsten
 * Request, weil die Pruefung bei JEDEM Request in die Datenbank sieht - es gibt
 * keinen zwischengespeicherten Zustand, den ein Widerruf noch einholen muesste.
 */
router.post('/:id/devices/:deviceId/revoke', validateRequest(), (req, res) => {
  const id = Number(req.params.id);
  const deviceId = Number(req.params.deviceId);
  if (!Number.isInteger(id) || !Number.isInteger(deviceId)) {
    return res.status(400).json({ error: 'Invalid id.', code: 400 });
  }
  // Das Geraet muss zu DIESEM Display gehoeren: sonst waere der Pfad eine
  // Verzierung und die Geraete-ID allein die Autoritaet.
  const database = db.get();
  const device = database.prepare('SELECT id FROM display_devices WHERE id = ? AND user_id = ?').get(deviceId, id);
  if (!device) return res.status(404).json({ error: 'Device not found.', code: 404, reason: 'displays_device_not_found' });

  revokeDisplayDevice(database, deviceId);
  return res.json({ data: { id: deviceId, revoked: true } });
});

/**
 * Die Zeile eines widerrufenen Geraets entfernen (D#1672).
 *
 * Dieselbe Regel wie `POST /auth/api-tokens/:id/remove`: nur was nicht mehr
 * gilt, geht. Ein gekoppeltes Geraet antwortet 409 mit `reason` - sein Weg
 * hinaus ist der Widerruf eine Route darueber.
 */
router.post('/:id/devices/:deviceId/remove', validateRequest(), (req, res) => {
  const id = Number(req.params.id);
  const deviceId = Number(req.params.deviceId);
  if (!Number.isInteger(id) || !Number.isInteger(deviceId)) {
    return res.status(400).json({ error: 'Invalid id.', code: 400 });
  }
  // Wie beim Widerruf: das Geraet muss zu DIESEM Display gehoeren.
  const database = db.get();
  const device = database.prepare('SELECT id FROM display_devices WHERE id = ? AND user_id = ?').get(deviceId, id);
  if (!device) return res.status(404).json({ error: 'Device not found.', code: 404, reason: 'displays_device_not_found' });

  if (!removeRevokedDisplayDevice(database, deviceId)) {
    return res.status(409).json({
      error: 'A paired device cannot be removed. Revoke it first.',
      code: 409,
      reason: 'display_device_active',
    });
  }
  return res.json({ data: { id: deviceId, removed: true } });
});

export default router;
