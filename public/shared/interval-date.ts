/**
 * Modul: Monats-/Jahres-Addition mit Tages-Klemmung
 * Zweck: `Datum + N Monate/Jahre`, Tag geklemmt auf den letzten Tag des Zielmonats
 *        (31. Januar + 1 Monat -> 28./29. Februar) - EINE Rechnung fuer jedes
 *        Modul, das eine Frist um Monate/Jahre verschiebt.
 * Abhängigkeiten: keine.
 *
 * Liegt unter public/, weil der Dialog der geteilten Ausgaben vor dem Speichern
 * dieselbe Zahl versaeumter Termine nennen muss, die der Server dann
 * ueberspringt (#1748). server/utils/interval-date.js reicht diese Datei
 * unveraendert durch - eine Rechnung fuer Server und Browser, keine Kopie.
 *
 * WARUM DIESE DATEI EXISTIERT: dieselbe Rechnung stand bereits zweimal im Baum -
 * server/services/subscriptions.js#addBillingCycle (monthly/yearly-Zweige) und
 * server/services/inventory-deadlines.js#warrantyEndDate (dessen eigener
 * Kommentar schon zugab, die erste Kopie zu spiegeln). Praevention waere die
 * dritte. Beide bestehenden Module sind jetzt duenne Fassaden darueber -
 * dasselbe Vorbild wie server/utils/reminder-schedule.js.
 */

/** Der naechste Termin einer Serie und die uebergangenen Termine. */
export type IntervalRun = {
  date: string;
  skipped: number;
};

export function dateKey(date: Date): string {
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

export function parseDateKey(value: string): Date {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) throw new Error('Date must be in YYYY-MM-DD format.');
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (dateKey(date) !== value) throw new Error('Date is invalid.');
  return date;
}

/** `value` (YYYY-MM-DD) + `months`, Tag geklemmt auf den letzten Tag des Zielmonats. */
export function addMonthsClamped(value: string, months: number): string {
  const date = parseDateKey(value);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + Number(months));
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return dateKey(date);
}

/** `value` (YYYY-MM-DD) + `years`, Tag geklemmt (29. Feb + 1 Jahr -> 28. Feb). */
export function addYearsClamped(value: string, years: number): string {
  const date = parseDateKey(value);
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCFullYear(date.getUTCFullYear() + Number(years));
  date.setUTCMonth(month);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), month + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return dateKey(date);
}

/**
 * Hebt den Tag von `value` (YYYY-MM-DD) auf `anchorDay`, soweit der Monat ihn
 * hat - sonst auf den Monatsletzten. Der Monat bleibt, und gesenkt wird nie.
 *
 * Das Gegenstueck zum Klemmen oben: `addMonthsClamped('2026-01-31', 1)` ist der
 * 28.02., und der naechste Schritt von dort der 28.03. - der 31. ist vergessen.
 * Eine Serie, die ihren Tag kennt, hebt nach jedem Schritt wieder an:
 * 31 -> 28/29 -> 31 (#1721).
 *
 * Ohne brauchbaren Anker (NULL, keine ganze Zahl von 1 bis 31) bleibt `value`,
 * wie es ist: dann gilt das Klemmen allein.
 */
export function liftToAnchorDay(value: string, anchorDay: unknown): string {
  if (!Number.isInteger(anchorDay) || (anchorDay as number) < 1 || (anchorDay as number) > 31) return value;
  const date = parseDateKey(value);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  const day = Math.min(anchorDay as number, lastDay);
  if (day <= date.getUTCDate()) return value;
  date.setUTCDate(day);
  return dateKey(date);
}

// Der naechste Termin einer Serie nach `dateText` - die EINE Rechnung, durch die
// der Buchungslauf der geteilten Ausgaben (generateRecurringExpense in
// server/services/split-expenses-scheduler.js), das Fortsetzen
// (nextRunNotBefore) und die Taschengeld-Gutschrift (#1734,
// server/services/reward-money.js) gehen.
//
// Monate und Jahre klemmen aufs Monatsende (server/utils/interval-date.js) und
// heben den Tag danach wieder auf `anchorDay`, den Tag, fuer den die Serie
// gedacht ist (`recurring_expenses.anchor_day`): 31.01. -> 28.02. -> 31.03.,
// jaehrlich 29.02. -> 28.02. -> im Schaltjahr wieder 29.02. Bis #1721 stand
// hier `setUTCMonth(+1)`: der 31. lief in den Folgemonat ueber (31.01. ->
// 03.03.), der Februar blieb ohne Buchung, und weil der naechste Schritt vom
// uebergelaufenen Datum ausging, kam die Serie nie zurueck.
//
// Ohne Anker (NULL) klemmt der Schritt nur. Woechentlich sind es sieben Tage,
// der Anker spielt dort nicht mit.
//
// Ein Termin in Datumsform, der kein Datum ist ("2026-02-31"), wird gelesen wie
// vor #1721: als der Tag, auf den `Date` ihn ueberlaufen laesst (03.03.). Die
// Route laesst so etwas nicht herein, aber die geteilten Helfer werfen daran,
// und ein Schritt, der wirft, liesse den Lauf an dieser Serie stuendlich
// scheitern, ohne sie je zu pausieren. Was auch `Date` nicht liest
// ("2026-13-01"), wirft hier wie zuvor.
/**
 * @param dateText
 * @param frequency
 * @param [anchorDay]
 */
export function addInterval(dateText: string, frequency: string, anchorDay: number | null = null): string {
  const from = dateKey(new Date(`${dateText}T00:00:00Z`));
  if (frequency === 'monthly') return liftToAnchorDay(addMonthsClamped(from, 1), anchorDay);
  if (frequency === 'yearly') return liftToAnchorDay(addYearsClamped(from, 1), anchorDay);
  const date = parseDateKey(from);
  if (frequency === 'weekly') date.setUTCDate(date.getUTCDate() + 7);
  return dateKey(date);
}

// Der erste Termin der Serie, der nicht vor `today` liegt, gezaehlt ab
// `dateText` in ganzen Intervallen - mit addInterval, also mit genau der
// Rechnung, mit der der Lauf nach jeder Buchung weiterrueckt. Bewusst gezaehlt
// und nicht gesprungen: wo die Serie nach n Schritten steht, sagt der Lauf, und
// eine zweite Rechnung daneben muesste ihm erst wieder gleichen (ohne Anker
// haengt der naechste Termin vom vorigen ab: 31.01. -> 28.02. -> 28.03.).
//
// `anchorDay` ist der Ankertag der Zeile; wer ihn weglaesst, bekommt das Raster
// einer Serie ohne Anker.
//
// `skipped` zaehlt die uebergangenen Termine. Ein Termin am Tag `today` gilt
// nicht als versaeumt: der naechste Lauf bucht ihn.
/**
 * @param dateText
 * @param frequency
 * @param today
 * @param [anchorDay]
 */
export function nextRunNotBefore(dateText: string, frequency: string, today: string, anchorDay: number | null = null): IntervalRun {
  // Ein Datum, das keins ist, oder ein Rhythmus, der nicht vorrueckt, bleibt
  // stehen, statt zu werfen oder endlos zu zaehlen.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateText)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(today))) return { date: dateText, skipped: 0 };
  let date = dateText;
  let skipped = 0;
  while (date < today) {
    let next: string;
    // "2026-13-01" hat die Form eines Datums und ist keins.
    try { next = addInterval(date, frequency, anchorDay); } catch { break; }
    if (!(next > date)) break;
    date = next;
    skipped += 1;
  }
  return { date, skipped };
}

/** Days per step of the subscription cycles that count in days. */
const CYCLE_DAYS: Record<string, number> = { daily: 1, weekly: 7 };

/** One billing cycle of a subscription after `value`: `interval` days, weeks, months or years, without an anchor day. */
export function addCycle(value: string, cycle: string, interval: number): string {
  if (cycle === 'monthly') return addMonthsClamped(value, interval);
  if (cycle === 'yearly') return addYearsClamped(value, interval);
  const date = parseDateKey(value);
  date.setUTCDate(date.getUTCDate() + CYCLE_DAYS[cycle] * interval);
  return dateKey(date);
}

/**
 * The first payment of a subscription that is not before `today`, and how many
 * lie before it (#1233): the dialog names that number, the server moves on to
 * that date. A payment due `today` is not missed. `lastDay`, the end date of the
 * subscription, only limits the number.
 */
export function nextPaymentNotBefore(value: string, cycle: string, interval: number, today: string, lastDay: string | null = null): IntervalRun {
  let date = value;
  let skipped = 0;
  if (!(date < today)) return { date, skipped };
  const days = CYCLE_DAYS[cycle];
  if (days) {
    // Steps of equal length: computed, a daily date typed decades back is no loop.
    const step = days * interval * 86_400_000;
    const start = parseDateKey(value).getTime();
    const steps = Math.ceil((parseDateKey(today).getTime() - start) / step);
    const last = lastDay && lastDay < today ? Math.max(0, Math.floor((parseDateKey(lastDay).getTime() - start) / step) + 1) : steps;
    return { date: dateKey(new Date(start + steps * step)), skipped: last };
  }
  while (date < today) {
    if (!lastDay || date <= lastDay) skipped += 1;
    date = addCycle(date, cycle, interval);
  }
  return { date, skipped };
}

/**
 * How many payments before `today` "book the missed ones" books (#3858): the due
 * dates of the subscription within its end date, without those already paid
 * (`paid`, the days with a row in `subscription_payments`: the run moves over
 * them and counts them for nothing), and no more than the `left` payments of a
 * limited one. A day that was counted while nothing was booked (`counted`, #3788)
 * is booked too, but takes none of `left`.
 */
export function missedPaymentsToBook(value: string, cycle: string, interval: number, today: string,
  { lastDay = null, left = null, paid = [], counted = [] }: { lastDay?: string | null, left?: number | null, paid?: string[], counted?: string[] } = {}): number {
  if (left != null && counted.length) {
    // Which day takes one of `left` depends on the order; the walk ends with the last of them.
    let booked = 0;
    let rest = left;
    for (let day = value; rest > 0 && day < today && (!lastDay || day <= lastDay); day = addCycle(day, cycle, interval)) {
      if (paid.includes(day)) continue;
      booked += 1;
      if (!counted.includes(day)) rest -= 1;
    }
    return booked;
  }
  let date = value;
  const onGrid = (day: string) => {
    const days = CYCLE_DAYS[cycle];
    if (days) return (parseDateKey(day).getTime() - parseDateKey(value).getTime()) % (days * interval * 86_400_000) === 0;
    while (date < day) date = addCycle(date, cycle, interval);
    return date === day;
  };
  const paidBefore = [...paid].sort().filter((day) => day >= value && day < today && (!lastDay || day <= lastDay) && onGrid(day));
  const open = nextPaymentNotBefore(value, cycle, interval, today, lastDay).skipped - paidBefore.length;
  return Math.max(0, Math.min(open, left ?? Infinity));
}
