/**
 * Modul: Inventar – Buchungsverknuepfungen
 * Zweck: n:m-Verknuepfung zu Budget-Buchungen (Stufe 3). Eigene,
 *        inventarspezifische Helfer statt eines geteilten services/-Moduls,
 *        weil bisher kein anderes Modul diese Kombination (n:m, rollenbehaftet,
 *        budget-sichtbarkeitsgefiltert) braucht - anders als document-links.js,
 *        das von Budget UND Split-Expenses geteilt wird.
 *
 * Sichtbarkeit wie server/routes/budget/helpers.js#budgetFilter():
 * im 'shared'-Modus (Standard) sieht jede:r alles, erst 'personal' filtert
 * nach visibility/owner_id. Kein Admin-Bypass.
 *
 * MIT EINER ABWEICHUNG (#659): fremde 'shared_amount'-Buchungen sind hier
 * unsichtbar, obwohl ihr Betrag anderswo mitzaehlt. Eine Verknuepfung sagt
 * aus, WOFUER das Geld war - also genau das, was die Stufe verbirgt - und
 * anders als bei einem Kontostand fehlt hier keine Summe, wenn die Buchung
 * wegbleibt. Deshalb budgetDetailsVisibleWhere() statt budgetVisibilityWhere().
 *
 * UND NUR MIT LESERECHT AUF DAS BUDGET. Der Pfad gehoert `inventory`, Titel,
 * Betrag und Datum kommen aus `budget`. Jede Funktion hier nimmt deshalb
 * einen `viewer` aus `budgetViewer(req)` statt einer nackten Nutzer-ID: ohne
 * `budget: read` (Mitgliedsrecht UND Token-Scope) gibt es keine Buchung - die
 * Liste bleibt leer, ein Nachschlagen antwortet wie bei einer unbekannten ID.
 * Ohne `viewer` gilt dasselbe, ein vergessener Aufrufer leakt also nichts
 * (Muster wie `documentViewer()` in services/document-links.js).
 *
 * Erwartete (is_pending) Buchungen sind grundsaetzlich nicht verknuepfbar -
 * nicht nur aus der Summe ausgeschlossen (Design-Doc §5.3), sondern gar nicht
 * erst linkbar, damit ein Verknuepfen nie unsichtbar folgenlos bleibt.
 */

import * as db from '../../db.js';
import { mayReadModule, resolveBudgetMode, budgetDetailsVisibleWhere } from '../../authorize/index.ts';
import { sqlInList } from '../../utils/sql-in-list.ts';
import { householdAmounts, householdCurrency } from '../../services/budget-household-amount.ts';

// Die Liste steht in fields.js, einer Quelle mit dem OpenAPI-Dokument (#2810).
export { ROLES } from './fields.js';

function mode() {
  return resolveBudgetMode(db.get());
}

/**
 * Wer schaut, und darf er das Budget lesen? Einmal je Anfrage gebildet und an
 * jede Funktion dieses Moduls gereicht.
 * @param {import('express').Request} req
 * @returns {{ userId: number, readsBudget: boolean }}
 */
export function budgetViewer(req) {
  return Object.freeze({
    userId: req.authUserId || req.session?.userId,
    readsBudget: mayReadModule(req, 'budget'),
  });
}

const readsBudget = (viewer) => viewer?.readsBudget === true;

/**
 * Liest eine einzelne Buchung, wenn sie fuer diese:n Betrachter:in sichtbar
 * ist - sonst null (bewusst nicht zwischen "existiert nicht" und "fremd"
 * unterschieden, das verriete ueber geratene IDs, welche Buchungen existieren).
 */
export function visibleEntry(entryId, viewer) {
  if (!readsBudget(viewer)) return null;
  const m = mode();
  const clause = budgetDetailsVisibleWhere('be', '?', { mode: m });
  const params = [entryId];
  if (m === 'personal') params.push(viewer.userId);
  return db.get().prepare(`SELECT be.* FROM budget_entries be WHERE be.id = ? AND ${clause}`).get(...params);
}

/**
 * Prueft, ob eine (bereits als sichtbar bestaetigte) Buchung ueberhaupt
 * verknuepfbar ist: keine materialisierte Serieninstanz, bereits gebucht.
 * Eine Stelle fuer beide Regeln, genutzt von linkEntry() UND vom
 * Kaufpreis-Vorbelegungs-Pfad in items.js#POST / - kann so nie auseinanderlaufen.
 * @returns {{error:string, code:number}|null}
 */
export function linkabilityError(entry) {
  if (entry.recurrence_parent_id != null) {
    return { error: 'Cannot link a generated recurrence instance - link the series entry instead.', code: 400 };
  }
  if (entry.is_pending) {
    return { error: 'Cannot link an expected booking that has not been booked yet.', code: 400 };
  }
  return null;
}

/** The currency a booking is in: that of its account, else the household's (#3785). */
export function entryCurrency(entry) {
  const account = db.get().prepare('SELECT currency FROM budget_accounts WHERE id = ?').get(entry.account_id);
  return account?.currency || householdCurrency(db.get());
}

/** Fuer die Kaufpreis-Vorbelegung (Design-Doc §5.6): hat diese Buchung bereits irgendeine Verknuepfung? */
export function entryHasLinks(entryId) {
  return db.get().prepare('SELECT 1 FROM inventory_item_entries WHERE entry_id = ?').get(entryId) != null;
}

/**
 * Verknuepft eine Buchung mit einem Gegenstand.
 * @returns {{ok:true}|{error:string, code:number, reason?:string}}
 */
export function linkEntry({ itemId, entryId, role, amountShare, viewer }) {
  const entry = visibleEntry(entryId, viewer);
  // Der Grund nennt den Fall (#1909): die Buchung gibt es
  // nicht mehr (geloescht, oder fuer diese Person nicht mehr sichtbar).
  if (!entry) return { error: 'Booking not found.', code: 404, reason: 'inventory_booking_not_found' };
  const linkError = linkabilityError(entry);
  if (linkError) return linkError;

  const existing = db.get().prepare(`
    SELECT id FROM inventory_item_entries WHERE item_id = ? AND entry_id = ? AND role = ?
  `).get(itemId, entryId, role);
  if (existing) return { error: 'This booking is already linked with this role.', code: 409, reason: 'inventory_booking_already_linked' };

  db.get().prepare(`
    INSERT INTO inventory_item_entries (item_id, entry_id, role, amount_share, created_by)
    VALUES (?, ?, ?, ?, ?)
  `).run(itemId, entryId, role, amountShare ?? null, viewer.userId);
  return { ok: true };
}

/**
 * Entfernt alle Verknuepfungen zwischen einem Gegenstand und einer Buchung
 * (rollenunabhaengig - der Pfad hat kein Rollen-Segment).
 * @returns {{ok:true}|{error:string, code:number, reason?:string}}
 */
export function unlinkEntry({ itemId, entryId, viewer }) {
  const entry = visibleEntry(entryId, viewer);
  if (!entry) return { error: 'Booking not found.', code: 404, reason: 'inventory_booking_not_found' };
  db.get().prepare('DELETE FROM inventory_item_entries WHERE item_id = ? AND entry_id = ?').run(itemId, entryId);
  return { ok: true };
}

/**
 * Verknuepfte, sichtbare, gebuchte Buchungen mehrerer Gegenstaende in einer
 * Abfrage (kein N+1 in Listen). Map itemId -> Buchungen, neueste zuerst.
 */
export function loadLinkedEntriesForItems(itemIds, viewer) {
  const ids = [...new Set((itemIds || []).filter((id) => Number.isInteger(id) && id > 0))];
  const byItem = new Map();
  if (!ids.length || !readsBudget(viewer)) return byItem;

  const m = mode();
  const visClause = budgetDetailsVisibleWhere('be', '?', { mode: m });
  const idList = sqlInList(ids);
  const params = [idList.param];
  if (m === 'personal') params.push(viewer.userId);

  const rows = db.get().prepare(`
    SELECT iie.item_id AS itemId, iie.id, iie.entry_id, iie.role, iie.amount_share, iie.created_at,
           be.title, be.amount, be.date, be.account_id, a.currency AS account_currency
    FROM inventory_item_entries iie
    JOIN budget_entries be ON be.id = iie.entry_id
    LEFT JOIN budget_accounts a ON a.id = be.account_id
    WHERE iie.item_id IN (${idList.sql}) AND be.is_pending = 0 AND ${visClause}
    ORDER BY be.date DESC, iie.id DESC
  `).all(...params);

  const household = householdCurrency(db.get());
  for (const { itemId, account_id: accountId, account_currency: currency, ...link } of rows) {
    // Only a booking on an account in another currency names it (#3785).
    if (currency && currency !== household) Object.assign(link, { account_id: accountId, currency });
    if (!byItem.has(itemId)) byItem.set(itemId, []);
    byItem.get(itemId).push(link);
  }
  return byItem;
}

/** Verknuepfte Buchungen eines einzelnen Gegenstands. */
export function loadLinkedEntries(itemId, viewer) {
  return loadLinkedEntriesForItems([itemId], viewer).get(itemId) || [];
}

/**
 * Vorzeichenbehaftete Summe ueber die (bereits gebucht/sichtbar gefilterten) Verknuepfungen,
 * in the household currency; `conversion` as in the budget totals, or null.
 * @param {any[]} links
 */
export function computeTotal(links) {
  // The list asks this per item: accounts and rates are read only where a booking needs them.
  if (!links.some((link) => link.currency)) {
    return { total: links.reduce((sum, link) => sum + link.amount, 0), conversion: null };
  }
  const { expenses: total, conversion } = householdAmounts(db.get()).convertRows(
    links.map((link) => ({ account_id: link.account_id ?? null, amount: link.amount })));
  return { total, conversion };
}
