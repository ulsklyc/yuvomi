/**
 * Module: Shopping lists (handover)
 * Purpose: GET /send-recipients, POST /:listId/send, POST /:listId/send-webhook
 *          and the imports from the meal plan and the pantry.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { str, date, collectErrors, MAX_SHORT } from '../../api/formats.ts';
import {
  handOverToShoppingList,
  handoverTooLarge,
  handoverTooLargeAnswer,
  leaveOut,
  materializeRecipeIngredients,
  mealPlanSource,
  namesLeftOut,
  previewHandover,
  previewItems,
  usualIngredientKeys,
} from '../../services/kitchen-handover.js';
import rateLimit from 'express-rate-limit';
import { emailService as defaultEmailService } from '../../services/email.js';
import { memberEmail, listEmailableMembers } from '../../services/member-email.js';
import { isHouseholdMember } from '../../services/household-members.js';
import { buildShoppingListMail } from '../../services/shopping-mail.js';
import { householdTimeZone, utcToWall } from '../../utils/timezone.js';
import { mayReadModule, mayWriteModule } from '../../authorize/index.ts';
import { validateRequest } from '../../api/validate-request.ts';
import { guardedFetch } from '../../services/notification-providers/guarded-fetch.js';
import {
  log,
  pathId,
  loadCategories,
  validCategoryNames,
  loadListItems,
  cfgGet,
} from './core.ts';

/**
 * Eigene Schranke fuer den Listenversand (#944). Der API-Limiter darueber
 * erlaubt 300 Anfragen je Minute - das ist fuer Lesen und Abhaken richtig
 * bemessen und fuer etwas, das eine Mail ausloest, zu grosszuegig: 300 Mails je
 * Minute an ein Haushaltsmitglied waeren keine Hilfe mehr, sondern eine Last
 * fuer dessen Postfach und fuer den SMTP-Server, in dessen Ruf sie sich
 * niederschlaegt.
 */
const sendListLimiter = rateLimit({
  windowMs: 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many send requests. Please wait a moment.', code: 429 },
});

// server/services/channel-delivery.js's PROVIDER_TIMEOUT_MS is restricted by a
// dependency-cruiser rule to notifications.js and medication-scheduler.js
// (depcruise/channel-delivery-importers, a hard rule with no baseline). The
// shopping webhook isn't a channel-delivery send, so it gets its own 8s
// constant instead - overridable for tests the same way
// document-storage.js's __setRequestTimeoutForTests works.
const DEFAULT_WEBHOOK_TIMEOUT_MS = 8_000;
let webhookTimeoutMs = DEFAULT_WEBHOOK_TIMEOUT_MS;

/**
 * Rechte auf einem anderen Modul, ohne Zeilenbezug: sie stehen als Middleware
 * VOR validateRequest() (#2810, Gruppe 8), damit eine Anmeldung ohne das Recht
 * ihre 403 `cross_module_access` vor jeder Pruefung der Anfrage bekommt - vor
 * einer unbekannten Liste (404) wie vor einem kaputten Rumpf (400), so wie
 * zuvor als erste Zeile des Handlers. Die Ruecknahme (`undo-transfer`) fragt
 * ihr Recht weiter im Handler: ob sie den Essensplan beruehrt, steht erst im
 * Rumpf.
 */
function requireMealsWrite(req: any, res: any, next: () => void) {
  // Der Import markiert die Zutaten als uebertragen - das sind Daten des
  // Essensplans, also braucht er dessen Schreibrecht, auch fuer die Vorschau.
  if (!mayWriteModule(req, 'meals')) {
    return res.status(403).json({ error: 'Write access to the meal plan is required.', code: 403, reason: 'cross_module_access' });
  }
  return next();
}

function requirePantryRead(req: any, res: any, next: () => void) {
  if (!mayReadModule(req, 'pantry')) {
    return res.status(403).json({ error: 'Read access to the pantry is required.', code: 403, reason: 'cross_module_access' });
  }
  return next();
}

// Der Versand-Limiter, damit ihn eine Testsuite zwischen den Faellen zuruecksetzen
// kann. Die Grenze bleibt so bei der Zahl, die fuer den Betrieb richtig ist,
// statt auf die Zahl anzuwachsen, die eine Testdatei gerade braucht.
export const __test = { sendListLimiter };

export function __setWebhookTimeoutForTests(ms?: number | null) {
  webhookTimeoutMs = ms ?? DEFAULT_WEBHOOK_TIMEOUT_MS;
}

export function registerSendRecipientsRoute(router: any) {
  // --------------------------------------------------------
  // GET /api/v1/shopping/send-recipients
  // Wer die Einkaufsliste per Mail bekommen kann (#944).
  // Response: { data: [{ id, display_name }] }
  //
  // EIGENER ENDPUNKT STATT `/family/members`. Der zeigt alle Konten ausser
  // Hauspersonal - also auch Geteilte-Ausgaben-Gaeste, die Externe sind. Wer die
  // Auswahl von dort speist, bietet einen Empfaenger an, den die Versandroute
  // zurueckweist; und stuende dort einmal jemand, den sie NICHT zurueckweist,
  // waere die Grenze nur in der Oberflaeche gezogen. Auswahl und Route fragen
  // deshalb dieselbe Funktion.
  //
  // Die Adressen bleiben hier: fuer die Auswahl reicht der Name, und wer sie
  // nicht herausgibt, kann sie auch nicht versehentlich anzeigen.
  // --------------------------------------------------------
  router.get('/send-recipients', validateRequest(), (req: any, res: any) => {
    void req;
    const members = listEmailableMembers(db.get())
      .map(({ id, display_name }) => ({ id, display_name }));
    res.json({ data: members });
  });
}

export function registerHandoverRoutes(router: any) {
  // --------------------------------------------------------
  // POST /api/v1/shopping/:listId/send
  // Die offenen Artikel der Liste an ein Haushaltsmitglied mailen (#944).
  // Body: { userId: number }   Response: { data: { sent: true, items: number } }
  //
  // DER EMPFAENGER IST EINE ID, NIE EINE ADRESSE. Naeme diese Route eine Adresse
  // aus dem Rumpf entgegen, waere Yuvomi fuer jeden angemeldeten Nutzer ein
  // offener Mailversender: beliebiger Text an beliebige Empfaenger, abgeschickt
  // vom SMTP-Server des Haushalts und in dessen Ruf. Die Adresse loest deshalb
  // der Server auf, aus derselben Quelle wie beim Passwort-Reset, und ein
  // Mitglied ohne hinterlegte Adresse ist schlicht nicht erreichbar.
  //
  // Gesendet wird eine Abschrift, kein Zugang: kein Link, kein Token, nichts das
  // weiterlebt. Wer die Liste laufend braucht, ist Mitglied und hat die App.
  // --------------------------------------------------------
  router.post('/:listId/send', sendListLimiter, validateRequest(), async (req: any, res: any, next: (err: unknown) => void) => {
    const listId = pathId(req, 'listId');
    // Diese Datei exportiert einen fertigen Router, keine Fabrik - eine
    // Abhaengigkeit laesst sich daher nicht ueber Parameter hineinreichen.
    // `app.locals` ist der Express-eigene Platz dafuer und hier der kleinere
    // Eingriff, als die Datei samt aller Aufrufer umzubauen. Im Betrieb ist der
    // Wert nie gesetzt und es bleibt beim Standarddienst.
    const emailService = req.app?.locals?.emailService || defaultEmailService;
    try {
      const database = db.get();
      const list = database.prepare('SELECT * FROM shopping_lists WHERE id = ?').get(listId);
      if (!list) return res.status(404).json({ error: 'List not found.', code: 404, reason: 'shopping_list_not_found' });

      const userId = Number(req.body?.userId);
      if (!Number.isInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: 'A recipient userId is required.', code: 400 });
      }

      // Reihenfolge der Pruefungen ist Absicht: erst der Empfaenger, dann die
      // Einrichtung, dann der Inhalt. Jede Meldung nennt genau eine Ursache und
      // die naechste Handlung - "es ging nicht" waere hier dreimal dasselbe Wort
      // fuer drei verschiedene Aufgaben.
      // NICHT einfach "gibt es diese users-Zeile": Hauspersonal und
      // Geteilte-Ausgaben-Gaeste haben ebenfalls ein Konto und einen Kontakt mit
      // Adresse, sind aber keine Haushaltsmitglieder - ein Gast ist ausdruecklich
      // ein Externer, den index.js aus jeder anderen /api/v1-Route aussperrt. Die
      // Auswahl im Dialog zeigt beide nicht; sie hier trotzdem anzunehmen hiesse,
      // die Grenze nur zu verstecken statt sie zu ziehen. Dieselbe Antwort wie
      // fuer ein unbekanntes Konto, damit sich aus ihr nicht ablesen laesst,
      // welche Konten es gibt.
      if (!isHouseholdMember(database, userId)) {
        return res.status(404).json({ error: 'Recipient not found.', code: 404 });
      }
      const recipient = database.prepare('SELECT id, display_name FROM users WHERE id = ?').get(userId);

      // `reason` neben der Meldung: die drei Absagen sind alle 422, und der Text
      // ist englisch wie jede Server-Meldung hier. Ohne eine maschinenlesbare
      // Unterscheidung koennte die Oberflaeche sie nicht in ihrer eigenen Sprache
      // ausdruecken - der Nutzen der drei getrennten Gruende endet sonst an der
      // Sprachgrenze. Additiv, also fuer bestehende Aufrufer unveraendert.
      const to = memberEmail(database, userId);
      if (!to) {
        return res.status(422).json({
          error: 'This member has no email address on their contact.', code: 422, reason: 'recipient_no_email',
        });
      }
      if (!emailService.isConfigured(database)) {
        return res.status(422).json({
          error: 'Email is not configured. Set up SMTP in Settings first.', code: 422, reason: 'smtp_unconfigured',
        });
      }

      const categories = loadCategories();
      const items = loadListItems(listId, categories);
      // Wer sich die Liste selbst schickt, braucht kein "X hat dir diese Liste
      // geschickt" ueber der eigenen Einkaufsliste.
      const sender = userId === req.authUserId
        ? null
        : database.prepare('SELECT display_name FROM users WHERE id = ?').get(req.authUserId);
      const wall = utcToWall(new Date().toISOString(), householdTimeZone(database));
      const sentAt = wall ? `${wall.date} ${wall.time}` : new Date().toISOString().slice(0, 16).replace('T', ' ');

      let mail;
      try {
        mail = buildShoppingListMail({
          list,
          items,
          categories,
          senderName: sender?.display_name || null,
          sentAt,
        });
      } catch (err: any) {
        // Eine leere Liste ist kein Serverfehler, sondern eine Eingabe, die
        // nichts bewirken kann. Only that case keeps its sentence; a failure
        // while rendering the mail goes to the central error handler (#2810) -
        // through `next`, since the catch around this block answers 502 for the
        // mail service.
        if (err?.code === 'nothing_open') {
          return res.status(422).json({ error: err.message, code: 422, reason: 'nothing_open' });
        }
        return next(err);
      }

      await emailService.sendMail(database, {
        to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        // Betreff und Rumpf tragen Listennamen und Artikel, also Nutzertexte.
        // Sie gehoeren in die Mail, nicht in das Log des Servers.
        logLabel: 'shopping list',
      });
      res.json({ data: { sent: true, items: mail.openCount } });
    } catch (err: any) {
      log.error('POST /:listId/send error:', err.message);
      res.status(502).json({ error: 'The email could not be sent.', code: 502 });
    }
  });

  // --------------------------------------------------------
  // POST /api/v1/shopping/:listId/send-webhook
  // Sendet die offenen Artikel einer Liste als JSON an eine haushaltweite
  // Webhook-URL, die ein Admin unter PUT /api/v1/shopping/webhook gesetzt hat.
  // Payload: { list: { id, name }, items: [{name, quantity, category}], sentAt }
  // Response: { data: { sent: true, items: count } }
  // --------------------------------------------------------
  // #2509-Review (Should change): der try stand bis hierher auch um die
  // DB-Lesungen, also beantwortete ein eigener Fehler (z.B. die frueher
  // falsche Spalte "amount") dasselbe 502 "nicht erreichbar" wie ein
  // tatsaechlich unerreichbares Ziel - genau so blieb der Bug lange verdeckt.
  // Express 5 reicht die Ablehnung eines async-Handlers von sich aus an den
  // zentralen Fehler-Handler weiter; der try/catch unten umschliesst deshalb
  // nur noch den Netzwerkaufruf selbst.
  router.post('/:listId/send-webhook', sendListLimiter, validateRequest(), async (req: any, res: any) => {
    const list = db.get().prepare('SELECT * FROM shopping_lists WHERE id = ?').get(req.params.listId);
    if (!list) return res.status(404).json({ error: 'List not found.', code: 404, reason: 'shopping_list_not_found' });

    const webhookUrl = cfgGet('shopping_webhook_url');
    if (!webhookUrl) {
      return res.status(422).json({ error: 'No shopping webhook URL configured.', code: 422, reason: 'shopping_webhook_unconfigured' });
    }

    // `quantity`, NICHT `amount`/`unit`: die Spalten gibt es nicht. Bis hier
    // stand `SELECT name, amount, unit, category`, und damit warf JEDER Versand
    // "no such column: amount". `shopping_items.quantity` ist EIN Textfeld
    // ("2 l"), eine Einheit fuehrt die Tabelle nicht - die Nutzlast nennt es
    // deshalb so, wie es ist.
    //
    // Sortierung nach Kategorie in Gang-Reihenfolge (#2509-Review, Should
    // change): nur `sort_order` mischte die Kategorien durcheinander, anders
    // als Seite und Mail (loadListItems() in core.ts, hier ohne dessen
    // uebrige Felder - die Nutzlast braucht nur die drei dokumentierten).
    const categories = loadCategories();
    const categoryOrder = categories.map((c: any, i: number) => `WHEN '${c.name.replace(/'/g, "''")}' THEN ${i}`).join(' ');
    const openItems = db.get().prepare(`
      SELECT name, quantity, category FROM shopping_items
      WHERE list_id = ? AND is_checked = 0
      ORDER BY CASE category ${categoryOrder} ELSE ${categories.length} END, sort_order ASC, created_at ASC
    `).all(req.params.listId);

    if (openItems.length === 0) {
      return res.status(422).json({ error: 'Nothing to send: the list has no open items.', code: 422, reason: 'nothing_open' });
    }

    const sentAt = new Date().toISOString();
    const body = JSON.stringify({
      list: { id: list.id, name: list.name },
      items: openItems.map((item: any) => ({
        name: item.name,
        quantity: item.quantity ?? null,
        category: item.category ?? null,
      })),
      sentAt,
    });

    try {
      // EIN ZIEL, DAS NICHT ANTWORTET, HAELT SONST DEN REQUEST (Review zu #2502).
      const response = await guardedFetch(webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(webhookTimeoutMs),
      });
      if (!response.ok) {
        log.error(`POST /:listId/send-webhook: webhook returned HTTP ${response.status}`);
        return res.status(502).json({ error: `Webhook returned HTTP ${response.status}.`, code: 502 });
      }

      res.json({ data: { sent: true, items: openItems.length } });
    } catch (err: any) {
      log.error('POST /:listId/send-webhook error:', err.message);
      // EIN LAN-ZIEL IST DER HAEUFIGSTE FALL, UND ER SAH AUS WIE EIN AUSFALL
      // (Review zu #2502). Home Assistant und ein eigenes n8n stehen im eigenen
      // Netz; der SSRF-Schutz weist sie ab, solange
      // NOTIFICATION_ALLOW_PRIVATE_NETWORK nicht gesetzt ist. Ohne eigenen Grund
      // bekam die Oberflaeche dafuer "nicht erreichbar" und der Admin suchte den
      // Fehler beim Ziel. `cause` mitlesen: der Wurf des Lookup-Hooks kommt je
      // nach Node-Pfad auch verpackt an.
      if (err?.name === 'BlockedAddressError' || err?.cause?.name === 'BlockedAddressError') {
        return res.status(422).json({
          error: 'The webhook target is on a private network. Set NOTIFICATION_ALLOW_PRIVATE_NETWORK=true to allow it.',
          code: 422,
          reason: 'shopping_webhook_private_network',
        });
      }
      res.status(502).json({ error: 'The webhook could not be reached.', code: 502 });
    }
  });

  // --------------------------------------------------------
  // POST /api/v1/shopping/:listId/import-meal-plan
  // Importiert Zutaten aus dem Essensplan eines Datumsbereichs in eine Liste.
  // Body: { from: YYYY-MM-DD, to: YYYY-MM-DD, preview?: boolean, exclude?: string[] }
  // preview:true rechnet nur (keine Schreib-Transaktion) - für die Vorschau
  // "X Zutaten aus Y Mahlzeiten" im Import-Dialog (Audit A1-22), dazu `items`:
  // was der Dialog zum Abwaehlen zeigt (#3792).
  // Response: { data: { transferred, added, skipped, meals, added_ids, ingredient_ids, usual_skipped?, preview?: true } }
  //
  // Seit R23 (D2) mit den Mahlzeiten, die aus einem Rezept geplant sind (vorher
  // las die Route nur meal_ingredients und uebersah sie), unter der EINEN
  // Dublettenregel der Kueche (services/kitchen-handover.js) und mit `added_ids`
  // fuer das Rueckgaengig - der Import schrieb bis dahin als einziger Kuechenweg
  // ohne Ruecknahme in die Liste.
  // --------------------------------------------------------
  router.post('/:listId/import-meal-plan', requireMealsWrite, validateRequest(), (req: any, res: any) => {
    const listId = pathId(req, 'listId');
    // DIE GEGENRICHTUNG (#1290): der Pfad sagt `shopping`, geschrieben wird
    // auch in den Essensplan. Die Uebernahme setzt das Flag
    // `on_shopping_list` auf den Zutaten, und das ist Essensplan-Bestand -
    // eine markierte Zutat ist danach weder erneut uebertragbar noch ohne
    // Ruecknahme zurueckzuholen. Ein Mitglied mit `meals: read` aenderte damit
    // fremde Plandaten, ein Token mit `shopping:write` allein ebenso.
    //
    // AUCH FUER `preview: true`, obwohl die Vorschau nichts schreibt: sie gibt
    // es nur, um den Schreibvorgang anzukuendigen ("X Zutaten aus Y
    // Mahlzeiten"), und sie zaehlt dafuer den Essensplan aus. Eine Vorschau,
    // die rechnet, und ein Import, der danach mit 403 endet, waeren eine
    // Zusage, die nicht haelt.
    // Das Recht auf den Essensplan prueft requireMealsWrite() vor diesem Handler.
    const list = db.get()
      .prepare('SELECT id FROM shopping_lists WHERE id = ?')
      .get(listId);
    if (!list) return res.status(404).json({ error: 'List not found.', code: 404, reason: 'shopping_list_not_found' });

    const vFrom = date(req.body.from, 'From date', true);
    const vTo = date(req.body.to, 'To date', true);
    const errors = collectErrors([vFrom, vTo]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
    if (vFrom.value! > vTo.value!) {
      return res.status(400).json({ error: 'From date must be before or equal to end date.', code: 400 });
    }

    const range = { from: vFrom.value, to: vTo.value };
    const empty = { transferred: 0, added: 0, updated: 0, updated_items: [], skipped: 0, meals: 0, added_ids: [], ingredient_ids: [] };

    // Vorschau (Audit A1-22): dieselbe Auswahl und Aggregation, aber ohne
    // Schreib-Transaktion - Rezept-Mahlzeiten werden dafuer aus dem Rezept
    // gelesen statt kopiert. Der Client zeigt "X Zutaten aus Y Mahlzeiten",
    // und seit R23 auch, wie viele davon schon auf der Liste stehen.
    //
    // Die Vorschau zaehlt ohne zu schreiben; dieselbe Zahl entscheidet vor dem
    // Import, ob sein Rueckgaengig in EINE Anfrage passt (#2810, Folge 5b,
    // services/kitchen-handover.js): sonst 400, bevor etwas geschrieben ist -
    // auch die Vorschau, damit der Dialog es vor dem Import sagt. Synchron, also
    // aendert sich zwischen Zaehlen und Schreiben nichts.
    const exclude: string[] = req.body.exclude ?? [];
    const include: string[] = req.body.include ?? [];
    const usual = usualIngredientKeys(db.get());
    const whole = mealPlanSource(db.get(), range, { materialize: false });
    const counted = leaveOut(whole, exclude, { usual, include });
    // Said like on every other kitchen path (#3792); what somebody left out by hand does not count.
    const usualSkipped = namesLeftOut(leaveOut(whole, exclude).ingredients, counted.ingredients);
    const leftAtHome = usualSkipped ? { usual_skipped: usualSkipped } : {};
    if (handoverTooLarge(counted.ingredients.length)) return res.status(400).json(handoverTooLargeAnswer());
    if (req.body.preview === true) {
      const { ingredients, rows, meals } = counted;
      if (!whole.ingredients.length) return res.json({ data: { ...empty, preview: true } });
      const { added, updated, skipped } = previewHandover(db.get(), listId, rows);
      // ALLE Zutaten, auch die abgewaehlten und ueblichen: sonst liesse sich keine zurueckholen.
      const items = previewItems(db.get(), listId, whole.rows, usual);
      return res.json({ data: { transferred: ingredients.length, added, updated, skipped, meals, ...leftAtHome, preview: true, items } });
    }
    // Vor der Transaktion: sie legt Zutaten aus Rezepten an.
    if (!counted.ingredients.length) return res.json({ data: { ...empty, ...leftAtHome } });

    const result = withTx(db.get(), () => {
      const usualNow = usualIngredientKeys(db.get());
      const dryRun = leaveOut(mealPlanSource(db.get(), range, { materialize: false }), exclude, { usual: usualNow, include });
      if (!dryRun.ingredients.length) {
        return { transferred: 0, meals: 0, added_ids: [], updated: 0, updated_items: [], skipped: 0, ingredient_ids: [] };
      }
      const activeMealIds = [...new Set(dryRun.ingredients.map((i: any) => i.meal_id))];
      materializeRecipeIngredients(db.get(), activeMealIds);
      const { ingredients, rows, meals } = leaveOut(mealPlanSource(db.get(), range, { materialize: false }), exclude, { usual: usualNow, include });
      return { transferred: ingredients.length, meals, ...handOverToShoppingList(db.get(), listId, rows, { addAmounts: true }) };
    });
    res.json({ data: { ...result, added: result.added_ids.length, ...leftAtHome } });
  });

  // --------------------------------------------------------
  // POST /api/v1/shopping/:listId/import-pantry
  // Setzt Vorratsartikel auf die Einkaufsliste (leer oder unter Mindestbestand).
  // Body: { items: [{ pantry_item_id, quantity? } | { pantry_product_id, quantity? }] }
  //
  // `pantry_product_id` hands over a household product (#1448): its name and
  // category, and the shortfall to its minimum over all its batches as the
  // quantity (step 3), or none, like an empty batch without a minimum.
  //
  // Die Mengen-Angabe kommt als fertiger Anzeigetext vom Client: shopping_items.quantity
  // ist Freitext, und die Einheiten des Vorrats ('pcs', 'can', …) sind erst über t()
  // lesbar. Die Übersetzung bleibt damit im Frontend, wo sie hingehört.
  //
  // Liegt derselbe Name bereits unabgehakt auf der Liste, wird übersprungen statt
  // dupliziert - zweimal "Milch" hilft im Supermarkt niemandem.
  // Response: { data: { added: number, skipped: number, added_ids: number[] } }
  //
  // `added_ids` traegt das Undo im Client: der Warenkorb in einer Vorratszeile war
  // die einzige Aktion des Kuechenmoduls, die etwas erzeugt und dafuer kein
  // Zuruecknehmen anbot - und sie sitzt 4px neben "Menge erhoehen", das das
  // Gegenteil bedeutet (Critique 2026-07-30). Ein verzoegerter Commit waere die
  // Alternative gewesen; dann muesste der Toast eine Anzahl versprechen, die erst
  // der Server kennt (Duplikate werden hier uebersprungen). Deshalb echtes Undo:
  // sofort einfuegen, IDs zurueckgeben, auf Wunsch genau diese wieder loeschen.
  //
  // LESEN BRAUCHT DAS LESERECHT DER QUELLE. Der Pfad-Guard misst diese Route als
  // `shopping`; Name und Kategorie der Vorratszeilen stehen danach auf der
  // Liste. Deshalb fragt die Route selbst nach `pantry: read` (beide Achsen),
  // vor der Listensuche wie die Uebertraege darueber.
  // --------------------------------------------------------
  router.post('/:listId/import-pantry', requirePantryRead, validateRequest(), (req: any, res: any) => {
    const listId = pathId(req, 'listId');
    // Das Leserecht auf den Vorrat prueft requirePantryRead() vor diesem Handler.
    const list = db.get()
      .prepare('SELECT id FROM shopping_lists WHERE id = ?')
      .get(listId);
    if (!list) return res.status(404).json({ error: 'List not found.', code: 404, reason: 'shopping_list_not_found' });

    const entries = Array.isArray(req.body.items) ? req.body.items : [];
    if (!entries.length) return res.json({ data: { added: 0, skipped: 0, added_ids: [] } });

    const validNames = validCategoryNames();
    // Gleiche Standard-Regel wie beim Artikel-POST oben: "Sonstiges" solange
    // es die Kategorie gibt, sonst die letzte nach Gang-Reihenfolge - die
    // beiden Routen sollen nicht auseinanderlaufen.
    const defaultCat = (validNames.includes('Sonstiges') ? 'Sonstiges' : validNames.at(-1)) ?? 'Sonstiges';

    // Die Dublettenregel ist die der ganzen Kueche (services/kitchen-handover.js,
    // R23 D2) - bis dahin stand hier eine eigene mit SQLites NOCASE, die nur
    // ASCII kennt: "Öl" und "öl" waren zwei Artikel.
    const result = withTx(db.get(), () => {
      const findPantryItem = db.get().prepare('SELECT name, category FROM pantry_items WHERE id = ?');
      const findPantryProduct = db.get().prepare('SELECT name, category FROM pantry_products WHERE id = ?');
      let missing = 0;
      const rows = [];
      for (const entry of entries) {
        const byProduct = entry?.pantry_item_id == null && entry?.pantry_product_id != null;
        const pantryItem = byProduct
          ? findPantryProduct.get(Number(entry.pantry_product_id))
          : findPantryItem.get(Number(entry?.pantry_item_id));
        if (!pantryItem) { missing += 1; continue; }
        const vQty = str(entry.quantity, 'quantity', { max: MAX_SHORT, required: false });
        const category = validNames.includes(pantryItem.category) ? pantryItem.category : defaultCat;
        rows.push({ name: pantryItem.name, quantity: vQty.value, category });
      }
      const { added_ids: addedIds, skipped } = handOverToShoppingList(db.get(), listId, rows);
      return { added: addedIds.length, skipped: skipped + missing, added_ids: addedIds };
    });

    res.json({ data: result });
  });
}
