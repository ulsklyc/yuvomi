/**
 * Modul: Email-Routen (Admin)
 * Zweck: SMTP-Konfiguration lesen/schreiben (passwortsicher) und Testmail senden.
 * Abhängigkeiten: express, server/db.js, server/services/email.js
 */
import express from 'express';
import * as db from '../db.js';
import { mayAppoint, refuseAppoint, requireAdmin } from '../middleware/require-admin.js';
import { validateRequest } from '../api/validate-request.ts';
import { emailService as defaultEmailService } from '../services/email.js';

/**
 * Was die Seite vor dem Speichern prueft, prueft der Server auch
 * (Re-Critique 2026-10-17): Port 99999 und der Absender "keine-mail" wurden mit
 * "gespeichert" quittiert und scheiterten erst beim ersten Versand. Der Port ist
 * eine ganze Zahl von 1 bis 65535, der Absender leer oder eine Adresse mit
 * genau einem @ und Text davor und danach - ohne Punktpflicht, weil ein
 * selbst betriebener Mailserver auch "yuvomi@nas" annimmt. Dieselbe Lesart
 * wie die Seite.
 *
 * Port und `secure` prueft das Schema der Operation (#2810): der Port ist dort
 * eine ganze Zahl von 1 bis 65535 oder null, mit derselben `reason`
 * `email_port_invalid`, `secure` einer von `ssl`, `starttls`, `none`. Hier
 * bleibt, was das Schema nicht sagt: die Form des Absenders nach dem Trimmen.
 */
const FROM_ADDRESS_RE = /^[^\s@]+@[^\s@]+$/;

export function emailConfigRefusal(body) {
  if (body.fromAddress !== undefined && body.fromAddress !== null) {
    const from = String(body.fromAddress).trim();
    if (from !== '' && !FROM_ADDRESS_RE.test(from)) {
      return { reason: 'email_from_invalid', error: 'Sender address must be an e-mail address.' };
    }
  }
  return null;
}

const FIELD_KEYS = {
  host: 'email_smtp_host',
  port: 'email_smtp_port',
  secure: 'email_smtp_secure',
  user: 'email_smtp_user',
  fromAddress: 'email_from_address',
  fromName: 'email_from_name',
};

// Default email resolver: the requesting user's linked contact email.
function defaultResolveUserEmail(getDb, userId) {
  const row = getDb().prepare(
    'SELECT email FROM contacts WHERE family_user_id = ? AND email IS NOT NULL AND email != \'\' LIMIT 1'
  ).get(userId);
  return row?.email || null;
}

export function buildRouter({ database, emailService = defaultEmailService, resolveUserEmail } = {}) {
  const getDb = () => (database || db.get());
  const router = express.Router();

  function cfgSet(key, value) {
    getDb().prepare(`INSERT INTO sync_config (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value);
  }

  // An unexpected error goes on to the central error handler: 500 with its
  // fixed sentence, logged with method and route (#2810).
  router.get('/config', requireAdmin, validateRequest(), (req, res) => {
    res.json({ data: emailService.getPublicConfig(getDb()) });
  });

  router.put('/config', requireAdmin, validateRequest(), (req, res) => {
    const body = req.body;
    const refusal = emailConfigRefusal(body);
    if (refusal) return res.status(400).json({ error: refusal.error, code: 400, reason: refusal.reason });
    // Ein env-gesteuertes Feld wird NICHT in die Datenbank geschrieben. Der
    // Wert wirkte ohnehin nicht (env gewinnt, services/email.js:resolve), und
    // gespeichert wäre er eine Zeitbombe: er würde in dem Moment aktiv, in dem
    // jemand die Umgebungsvariable entfernt.
    const locked = field => emailService.isEnvControlled?.(field) === true;
    // Der Mailserver traegt die Ruecksetz-Links: ihn aendern geht nur mit
    // Browser-Anmeldung (`appoint`). Verglichen wird mit dem, was GET /config
    // zeigt - ein unveraendert zurueckgeschicktes Formular ist keine Aenderung.
    // Ein mitgeschicktes Passwort ist immer eine: ein Vergleich verriete das alte.
    /** @type {Record<string, unknown>} */
    const shown = emailService.getPublicConfig(getDb());
    const changes = Object.keys(FIELD_KEYS).some((field) => body[field] !== undefined && !locked(field)
        && String(body[field] ?? '').trim() !== String(shown[field] ?? '').trim())
      || (!locked('pass') && (!!body.pass || (body.clearPassword === true && shown.passwordSet)));
    if (changes && !mayAppoint(req)) return refuseAppoint(req, res);
    for (const [field, key] of Object.entries(FIELD_KEYS)) {
      if (body[field] === undefined || locked(field)) continue;
      cfgSet(key, String(body[field] ?? '').trim());
    }
    // Password is write-only: only change it when explicitly provided.
    if (locked('pass')) {
      // nichts tun: EMAIL_SMTP_PASS kommt aus der Umgebung
    } else if (typeof body.pass === 'string' && body.pass !== '') {
      cfgSet('email_smtp_pass', body.pass);
    } else if (body.clearPassword === true) {
      cfgSet('email_smtp_pass', '');
    }
    res.json({ data: emailService.getPublicConfig(getDb()) });
  });

  router.post('/test', requireAdmin, validateRequest(), async (req, res) => {
    const resolver = resolveUserEmail || ((uid) => defaultResolveUserEmail(getDb, uid));
    const to = (typeof req.body?.to === 'string' && req.body.to.trim())
      ? req.body.to.trim()
      : resolver(req.authUserId);
    if (!to) {
      // Die Testmail geht an die eigene Adresse aus Konto -> E-Mail; der
      // Grund laesst die Seite genau dorthin verweisen.
      return res.status(400).json({ error: 'No recipient email available for this account.', code: 400, reason: 'email_no_recipient' });
    }
    const result = await emailService.sendTest(getDb(), to);
    res.json({ data: result });
  });

  return router;
}

export default buildRouter();
