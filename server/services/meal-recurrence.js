function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function mealWeekday(dateStr) {
  const day = new Date(dateStr + 'T00:00:00Z').getUTCDay();
  return (day + 6) % 7;
}

function datesForTemplateInRange(template, from, to) {
  const start = template.start_date > from ? template.start_date : from;
  // end_date ist die letzte erlaubte Wiederholung (einschließlich); NULL heißt
  // unbegrenzt. Ohne diese Grenze materialisierte jede aufgeschlagene Woche eine
  // weitere Instanz, ohne dass die Serie je hätte enden können (#619).
  const end = template.end_date && template.end_date < to ? template.end_date : to;
  const dates = [];
  for (let cursor = start; cursor <= end; cursor = addDays(cursor, 1)) {
    if (mealWeekday(cursor) === template.weekday) dates.push(cursor);
  }
  return dates;
}

const VALID_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6]; // 0 = Monday, 6 = Sunday

/**
 * Die Vorkommen von Wochenserien im Zeitraum from..to (einschliesslich), die
 * noch keine Zeile haben und angelegt werden muessten: `[{ template, date }]`,
 * nach Vorlage und Datum sortiert. EINE Regel fuer den Materialisierer, die
 * Belegt-Pruefung von apply-plan und den Kalender-Feed (#1759) - eine Kopie liefe beim naechsten
 * Randfall (Serienende, Ausnahme) still auseinander. Ein Vorkommen faellt weg,
 * wenn eine Ausnahme es streicht (geloescht oder weggeschoben) oder die Serie
 * an dem Tag schon eine Zeile hat; die zaehlt dann selbst, mit ihrem heutigen
 * meal_type. Liest nur.
 * @param {any} conn
 * @param {string} from
 * @param {string} to
 */
function pendingOccurrences(conn, from, to) {
  const templates = conn.prepare(`
    SELECT *
    FROM meal_recurrence_templates
    WHERE start_date <= ?
      AND (end_date IS NULL OR end_date >= ?)
    ORDER BY id ASC
  `).all(to, from);
  if (!templates.length) return [];

  const hasException = conn.prepare(`
    SELECT 1
    FROM meal_recurrence_exceptions
    WHERE template_id = ? AND date = ?
  `);
  // The second half: the meal of this day may stand on another one. The exception
  // of a move goes when the end of the series is drawn in front of it (#4101).
  const hasMeal = conn.prepare(`
    SELECT 1
    WHERE EXISTS (SELECT 1 FROM meals WHERE recurrence_template_id = @series AND date = @day)
       OR EXISTS (SELECT 1 FROM meals WHERE recurrence_template_id = @series AND recurrence_date = @day)
  `);
  const pending = [];
  for (const template of templates) {
    if (!VALID_WEEKDAYS.includes(template.weekday)) continue;
    for (const date of datesForTemplateInRange(template, from, to)) {
      if (hasException.get(template.id, date) || hasMeal.get({ series: template.id, day: date })) continue;
      pending.push({ template, date });
    }
  }
  return pending;
}

/**
 * The stored part of a series behind its new end goes: the meals after it and the
 * skipped days. A meal moved there from a week in front of the end goes for good:
 * its week stays skipped. A meal that stays may stand for a week behind the end (#4101).
 * On a day of the series that no other meal stands for it takes that day over:
 * otherwise a longer series would leave the week it stood for empty. Anywhere
 * else it keeps its week and is not planned twice. Runs in the caller's transaction.
 * @param {import('../authorize/index.ts').Database} conn
 * @param {number} templateId
 * @param {string} end
 */
function cutSeriesAfter(conn, templateId, end) {
  conn.prepare('DELETE FROM meals WHERE recurrence_template_id = ? AND date > ?').run(templateId, end);
  conn.prepare('DELETE FROM meal_recurrence_exceptions WHERE template_id = ? AND date > ?').run(templateId, end);
  conn.prepare(`
    UPDATE meals SET recurrence_date = date
    WHERE recurrence_template_id = ? AND recurrence_date > ?
      AND date >= (SELECT start_date FROM meal_recurrence_templates t WHERE t.id = meals.recurrence_template_id)
      AND (julianday(recurrence_date) - julianday(date)) % 7 = 0
      AND NOT EXISTS (
        SELECT 1 FROM meals other
        WHERE other.recurrence_template_id = meals.recurrence_template_id AND other.recurrence_date = meals.date
      )
  `).run(templateId, end);
}

export { addDays, cutSeriesAfter, mealWeekday, datesForTemplateInRange, pendingOccurrences };
