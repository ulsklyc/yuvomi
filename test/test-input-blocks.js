/**
 * Modul: Eingabe-Bausteine und Dialogregeln (Critique R24, Schritt 3)
 * Zweck: Die Bausteine, die die Critique vom 26.10. app-weit vereinheitlicht
 *        hat, und dass ihre Aufrufer sie benutzen:
 *          - das Intervall als Satz (utils/interval-sentence.ts): "Alle [2]
 *            Wochen" in Entsorgung, Abos und Haushaltshilfe, die Wortstellung
 *            aus dem Locale-Text;
 *          - die Zeitspanne Beginn/Ende in EINER Zeile (`.form-pair`) im
 *            Schichtart-Dialog, kein "image-off" am Symbol-Knopf.
 *        Der Farbwaehler hat seine eigene Suite (test:color-picker), die
 *        Personenzeile steht in test:people-pickers.
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-input-blocks.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { birthdayEditor } from './birthdays-harness.js';
import { withBudget } from './budget-harness.js';
import { DESKTOP, PHONE } from './css-cascade.js';
import { appCss, live, one, within } from './drawn-app.js';
import { select } from './fake-dom.js';
import { withHousekeeping } from './housekeeping-harness.js';
import { markupOf } from './lit-markup.js';
import { withMeals } from './meals-harness.js';
import { withStage } from './overview-harness/stage.js';
import { readFileSync } from './read-source.js';
import { shiftTypeRow, withSchedule } from './schedule-harness.js';

const { intervalSentenceHtml } = await import('../public/utils/interval-sentence.ts');

// Echte Saetze einer Sprache fuer den Loader-Stub von t() (globalThis.__tDict).
const localeDict = (locale) => {
  const { common } = JSON.parse(readFileSync(new URL(`../public/locales/${locale}.json`, import.meta.url), 'utf8'));
  return Object.fromEntries(Object.entries(common).filter(([k]) => k.startsWith('everyN')).map(([k, v]) => [`common.${k}`, v]));
};
const withLocale = (locale, fn) => {
  globalThis.__tDict = localeDict(locale);
  globalThis.__locale = locale;
  const reset = () => { delete globalThis.__tDict; delete globalThis.__locale; };
  let result;
  try { result = fn(); } catch (err) { reset(); throw err; }
  if (typeof result?.then === 'function') return result.finally(reset);
  reset();
  return result;
};
const words = (html) => [...html.matchAll(/<span class="interval-sentence__word"[^>]*>([^<]*)<\/span>/g)].map((m) => m[1]);

test('Intervall-Satz: das Feld steht an der Stelle von {{count}}, Woerter davor und danach, benannte Gruppe', () => {
  withLocale('de', () => {
    const html = intervalSentenceHtml({ key: 'common.everyNWeeks', count: 2, countHtml: '<input id="n">', labelledBy: 'lbl', className: 'x' });
    assert.match(html, /^<div class="interval-sentence x" role="group" aria-labelledby="lbl" data-interval-key="common\.everyNWeeks">/);
    assert.match(html, /<span class="interval-sentence__word" data-interval-part="before">Alle<\/span><input id="n"><span class="interval-sentence__word" data-interval-part="after">Wochen<\/span><\/div>$/,
      'das Feld steht genau dort, wo der Text {{count}} traegt');
  });
  // Ein Anhaengsel an der Zahl ("2. héten") bleibt an der Zahl, nicht am Wort.
  withLocale('hu', () => {
    assert.deepEqual(words(intervalSentenceHtml({ key: 'common.everyNWeeks', count: 2, countHtml: '<input>', labelledBy: 'l' })), ['Minden', '.', 'héten']);
  });
});

// R24 S4, Frage F1: bei 1 las der Satz "Alle 1 Wochen". Die Form waehlt die
// Zahl (Intl.PluralRules der UI-Sprache), in jeder Sprache mit ihren Kategorien.
test('Intervall-Satz F1: die Woerter folgen der Zahl - Singular bei 1, few/many, wo die Sprache sie hat', () => {
  const satz = (locale, key, count) => withLocale(locale, () => words(intervalSentenceHtml({ key, count, countHtml: '<input>', labelledBy: 'l' })).join(' '));
  assert.equal(satz('de', 'common.everyNWeeks', 1), 'Alle Woche');
  assert.equal(satz('de', 'common.everyNWeeks', 2), 'Alle Wochen');
  assert.equal(satz('de', 'common.everyNDays', 1), 'Alle Tag');
  assert.equal(satz('en', 'common.everyNMonths', 1), 'Every month');
  assert.equal(satz('pl', 'common.everyNMonths', 2), 'Co miesiące');
  assert.equal(satz('pl', 'common.everyNMonths', 5), 'Co miesięcy');
  assert.equal(satz('ru', 'common.everyNWeeks', 21), 'Раз в неделю');
  assert.equal(satz('de', 'common.everyNWeeks', ''), 'Alle Wochen', 'ein leeres Feld behaelt den Basissatz');
});

test('Intervall-Satz F1, Abos: die Einheit ist eine Wahl IM Satz, ihre Woerter folgen Zahl und Einheit', () => {
  withLocale('de', () => {
    const html = intervalSentenceHtml({ units: { id: 'u', options: ['daily', 'weekly', 'monthly', 'yearly'], selected: 'monthly' }, count: 1, countHtml: '<input>', labelledBy: 'l' });
    assert.match(html, /data-interval-units/);
    assert.match(html, /<select class="form-input" id="u" aria-labelledby="l"><option value="daily">Tag<\/option><option value="weekly">Woche<\/option><option value="monthly" selected>Monat<\/option><option value="yearly">Jahr<\/option><\/select><\/div>$/,
      'bei 1 im Singular - "Alle [1] [Monat]"');
    assert.deepEqual(words(html), ['Alle']);
    const zwei = intervalSentenceHtml({ units: { id: 'u', options: ['monthly'], selected: 'monthly' }, count: 2, countHtml: '<input>', labelledBy: 'l' });
    assert.match(zwei, /<option value="monthly" selected>Monate<\/option>/);
  });
  // Das Wort vor der Zahl kommt aus dem Satz der gewaehlten Einheit - so stimmt das Geschlecht.
  withLocale('fr', () => {
    const woche = intervalSentenceHtml({ units: { id: 'u', options: ['daily', 'weekly'], selected: 'weekly' }, count: 2, countHtml: '<input>', labelledBy: 'l' });
    assert.deepEqual(words(woche), ['Toutes les']);
  });
});

test('Intervall-Satz: jede Sprache hat die vier Saetze mit genau einem {{count}}', () => {
  const dir = new URL('../public/locales/', import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const { common } = JSON.parse(readFileSync(new URL(file, dir), 'utf8'));
    for (const key of ['everyNDays', 'everyNWeeks', 'everyNMonths', 'everyNYears', 'everyNDays_one', 'everyNWeeks_one', 'everyNMonths_one', 'everyNYears_one']) {
      assert.equal((common[key]?.match(/\{\{count\}\}/g) ?? []).length, 1, `${file}: common.${key} = ${common[key]}`);
      assert.doesNotMatch(common[key], /\bN\b/, `${file}: common.${key} traegt noch das Buchstaben-N`);
    }
  }
});

test('Intervall-Satz: Abos fragen und sagen den Zyklus als Satz (Critique R24)', async () => {
  // Die Entsorgung misst ihren Satz am gezeichneten Dialog: Schluessel je Wiederholung und
  // Wechsel in test-waste-ui.js ("Termin-Dialog"), die Zahl der Serie in test-waste-page.js.
  const abo = { id: 4, name: 'Zeitung', amount: 12, currency: 'EUR', status: 'active', billing_cycle: 'monthly', cycle_interval: 3, next_payment_date: '2026-11-20', monthly_base: 4, category_id: null, payment_method_id: null };
  const answers = {
    '/budget/subscriptions': { data: { subscriptions: [abo], summary: { active_count: 1, base_currency: 'EUR', monthly_total: 4, monthly_budget: 0, remaining_budget: null, by_category: [], by_payment_method: [] }, rates: null } },
    '/budget/subscriptions/meta': { data: { categories: [], payment_methods: [], billing_cycles: ['weekly', 'monthly', 'yearly'], accounts: [] } },
  };
  await withBudget({ tab: 'subscriptions', answers }, async (page) => {
    const { openSubscriptionModal } = await import('../public/pages/subscriptions/dialogs/subscription.ts');
    const { cycleLabel } = await import('../public/pages/subscriptions/dates.ts');
    /** @param {any} [subscription] */
    const sentence = async (subscription) => {
      openSubscriptionModal(subscription);
      const panel = await page.dialog();
      const group = one(panel, '.interval-sentence');
      assert.equal(panel.querySelectorAll('#subscription-cycle').length, 1, 'ein Feld fuer den Zyklus');
      const select = one(group, 'select#subscription-cycle');
      return {
        named: panel.querySelectorAll(`#${group.getAttribute('aria-labelledby')}`).length,
        count: one(group, '#subscription-interval').getAttribute('value'),
        units: select.querySelectorAll('option').map((o) => o.getAttribute('value')),
        chosen: select.querySelectorAll('option').filter((o) => o.hasAttribute('selected')).map((o) => o.getAttribute('value')),
        words: words(group.outerHTML).join(' '),
      };
    };
    await withLocale('de', async () => {
      assert.deepEqual(await sentence(abo), { named: 1, count: '3', units: ['weekly', 'monthly', 'yearly'], chosen: ['monthly'], words: 'Alle' });
      assert.equal((await sentence()).count, '1', 'ein neues Abo beginnt mit jedem Monat');
      assert.equal(cycleLabel(/** @type {any} */ (abo)), 'Alle 3 Monate', 'die Zeile sagt denselben Satz');
    });
    assert.match(one(page.container, '.subscription-card').textContent, /common\.everyNMonths/, 'und steht so in der Liste');
  });
});

test('Intervall-Satz: die Haushaltshilfe fragt beim Anlegen und beim Bearbeiten einer Arbeit im Satz', async () => {
  await withHousekeeping({}, async (page) => {
    const { openTaskCreateModal } = await import('../public/pages/housekeeping/dialogs/task-create.ts');
    const { openTaskEditModal } = await import('../public/pages/housekeeping/dialogs/task-edit.ts');
    const ways = [
      { open: () => openTaskCreateModal(/** @type {any} */ (page.container)), count: '7' },
      { open: () => openTaskEditModal(/** @type {any} */ ({ id: 1, name: 'Fenster', area: 'Bad', frequency_days: 1 }), /** @type {any} */ (page.container)), count: '1' },
    ];
    for (const { open, count } of ways) {
      withLocale('de', () => {
        open();
        const { panel } = page.openDialog();
        const group = one(panel, '.interval-sentence');
        assert.equal(panel.querySelectorAll(`#${group.getAttribute('aria-labelledby')}`).length, 1, 'die Gruppe traegt ihr Label');
        const input = one(group, 'input[name="frequency_days"]');
        assert.equal(String(/** @type {any} */ (input).value || input.getAttribute('value')), count);
        assert.deepEqual(group.querySelectorAll('.interval-sentence__word').map((w) => w.textContent), ['Alle', count === '1' ? 'Tag' : 'Tage'], 'der Satz kennt seine Zahl');
      });
    }
  });
});

test('Intervall-Satz: beim Tippen und beim Wechsel der Einheit folgen die Woerter, ohne dass ein Aufrufer etwas verdrahtet', async () => {
  await withStage({}, async ({ doc }) => {
    // Eine frische Fassung des Moduls: sein Listener haengt am Dokument, das beim Laden steht.
    await import(/** @type {any} */ (`../public/utils/interval-sentence.ts?live=${Date.now()}`));
    withLocale('de', () => {
      doc.body.insertAdjacentHTML('beforeend', intervalSentenceHtml({ key: 'common.everyNWeeks', count: 2, countHtml: '<input id="n" type="number" value="2">', labelledBy: 'l' }));
      const group = one(doc.body, '.interval-sentence');
      const text = () => group.querySelectorAll('.interval-sentence__word').map((w) => w.textContent).join(' ');
      const input = /** @type {any} */ (one(group, '#n'));
      for (const [type, value, want] of [['input', '1', 'Alle Woche'], ['change', '3', 'Alle Wochen']]) {
        input.value = value;
        input.dispatchEvent({ type, bubbles: true });
        assert.equal(text(), want, `${type}: ${value}`);
      }
    });
  });
});

test('Schichtart: Beginn und Ende in EINER Zeile, das Symbol ohne durchgestrichenes Bild', async () => {
  const { scheduleDoor: schedule } = await import('./schedule-door.js');
  const html = schedule.shiftFields({});
  assert.match(html, /<div class="form-pair schedule-time-pair"><div class="form-field[^"]*">[^]*?name="start_time"[^]*?<\/div><div class="form-field[^"]*">[^]*?name="end_time"[^]*?<\/div><\/div>$/, 'Beginn und Ende stehen als Paar');
  assert.doesNotMatch(html, /image-off/);
  assert.match(html, /data-action="pick-shift-icon"><i [^>]*data-lucide="plus"/, 'ohne Symbol das Plus der Auswahl');
  assert.match(schedule.shiftFields({ icon: 'moon' }), /data-action="pick-shift-icon"><i [^>]*data-lucide="moon"/);
  // Und so auch, wenn eine Vorlage oder die Auswahl das Symbol am offenen Formular setzt oder wegnimmt,
  // und in der Liste an einer Schichtart ohne Symbol.
  await withSchedule({ path: '/schedule/planning', types: [shiftTypeRow()] }, async (page) => {
    const { setShiftIconButtonIcon } = await import('../public/pages/schedule/presets.ts');
    const { shiftTypeRow: row } = await import('../public/pages/schedule/views/shift-types.ts');
    page.container.insertAdjacentHTML('beforeend', `<div id="probe">${html}${markupOf(row(/** @type {any} */ (shiftTypeRow())))}</div>`);
    const button = one(page.container, '#probe [data-action="pick-shift-icon"]');
    const icons = () => button.querySelectorAll('svg').map((el) => String(el.getAttribute('class')));
    setShiftIconButtonIcon(/** @type {any} */ (button), 'moon');
    assert.deepEqual(icons(), ['lucide lucide-moon']);
    setShiftIconButtonIcon(/** @type {any} */ (button), null);
    assert.deepEqual(icons(), ['lucide lucide-plus'], 'weggenommen: wieder das Plus');
    assert.equal(page.container.querySelectorAll('#probe .schedule-type-row > :is(i, svg)').length, 0, 'die Zeile zeigt kein Ersatzbild');
    assert.equal(page.container.querySelectorAll('[data-lucide="image-off"], .lucide-image-off').length, 0);
  });
});

// R24, Critique G1-Geburtstage-P3-1 (Hinweis-Ort): „Jeder Geburtstag wird
// automatisch zum Kalender ... hinzugefuegt" stand unter dem Aufklapper ueber
// dem Fuss - nach dem Ausfuellen. Jetzt ist er der Hinweis des Datumsfelds.
test('Geburtstag: der Kalender-Hinweis steht am Datum, nicht ueber dem Fuss', async () => {
  const editor = await birthdayEditor();
  assert.ok(editor, 'der Editor geht auf');
  const hints = select(editor.root, '.form-hint').filter((el) => el.textContent.includes('birthdays.calendarHint'));
  assert.equal(hints.length, 1, 'der Hinweis steht genau einmal');
  const group = hints[0].closest('.form-group');
  assert.ok(group && select(group, '#bd-birth-date').length === 1, 'als Hinweis des Datumsfelds');
  assert.equal(select(editor.root, '.birthday-modal__hint').length, 0, 'kein zweiter Ort ueber dem Fuss');
  assert.equal(select(editor.root, 'details.form-advanced').filter((el) => el.textContent.includes('birthdays.calendarHint')).length, 0,
    'nicht unter dem Aufklapper');
});

test('Bild: das Vorschaubild ist der EINE Knopf, das Abzeichen sagt "aenderbar", Entfernen nur als Text mit Bild', async () => {
  const { mediaPickerBadgeHtml } = await import('../public/utils/media-picker.ts');
  assert.equal(mediaPickerBadgeHtml(), '<span class="media-picker__badge" aria-hidden="true"><i data-lucide="pencil"></i></span>');
  /** @param {string | null} photo */
  const photoWrap = async (photo) => {
    const opened = await birthdayEditor({ mode: 'edit', birthday: { id: 9, name: 'Oma Erna', birth_date: '1950-04-03', photo_data: photo } });
    assert.ok(opened, 'der Editor geht auf');
    const [wrap] = select(opened.root, '.birthday-modal__photo-wrap');
    assert.ok(wrap, 'der Bildbereich steht');
    return { root: opened.root, wrap };
  };
  const { root, wrap } = await photoWrap(null);
  const [picker] = select(wrap, '.media-picker');
  assert.ok(picker, 'Bild und Abzeichen stehen in einem media-picker');
  const [preview, badgeEl, ...rest] = picker.children;
  assert.equal(rest.length, 0, 'nichts weiter im media-picker');
  assert.equal(preview?.tagName, 'BUTTON', 'das Vorschaubild ist der Knopf');
  assert.equal(preview.getAttribute('id'), 'birthday-preview');
  assert.equal(preview.getAttribute('type'), 'button');
  assert.ok(preview.classList.contains('birthday-avatar-editor'));
  assert.equal(badgeEl?.outerHTML, mediaPickerBadgeHtml(), 'daneben das geteilte Abzeichen');
  assert.equal(select(root, '#bd-photo-edit, .birthday-modal__photo-action').length, 0, 'kein zweiter Knopf mit demselben Stift');
  assert.equal(select(root, 'button').filter((b) => select(b, '[data-lucide="pencil"]').length).length, 0,
    'der Stift ist kein Knopf');
  const [remove] = select(wrap, '#bd-remove-photo');
  assert.ok(remove, 'Entfernen steht im Bildbereich');
  assert.equal(remove.tagName, 'BUTTON');
  assert.equal(remove.getAttribute('type'), 'button');
  assert.deepEqual([...remove.classList].sort(), ['btn', 'btn--ghost', 'btn--sm', 'media-picker__remove'], 'ein leiser Textknopf');
  assert.equal(remove.textContent, 'birthdays.removePhoto', 'nur Text, kein Symbol');
  assert.ok(remove.hasAttribute('hidden'), 'ohne Bild kein Entfernen');
  assert.ok(!select((await photoWrap('data:image/png;base64,AAAA')).wrap, '#bd-remove-photo')[0]?.hasAttribute('hidden'), 'mit Bild steht es');
  const css = appCss('birthdays.css');
  for (const env of [PHONE, DESKTOP]) {
    const at = (/** @type {string} */ prop) => css.value(/** @type {any} */ (badgeEl), prop, { env: within(css, env), state: live() });
    assert.equal(at('pointer-events'), 'none', 'das Abzeichen nimmt dem Knopf keinen Tipp');
    assert.equal(at('position'), 'absolute');
  }
});

test('Dialogregel Erstfokus: dialogInitialFocus - Anlegen das erste Feld, Bearbeiten "edit" (Loader-Stub gleich)', async () => {
  const real = await import('../public/components/modal/focus-trap.ts');
  const stub = await import('/components/modal/index.ts');
  assert.notEqual(real.dialogInitialFocus, stub.dialogInitialFocus, 'Reichweite: die echte Fassung und der Stub');
  for (const { dialogInitialFocus } of [real, stub]) {
    assert.equal(dialogInitialFocus(true), 'edit');
    assert.equal(dialogInitialFocus(false), 'first-field');
    // R24 S11: ein Dialog, dessen erstes Pflichtfeld eine Auswahl ist, nennt sie (Selektor).
    assert.equal(dialogInitialFocus(false, '#activity-type'), '#activity-type');
    assert.equal(dialogInitialFocus(true, '#activity-type'), 'edit', 'Bearbeiten bleibt am Finger der Titel');
  }
});

// --------------------------------------------------------------------------
// Portionen-Stepper (R24, E12 - Critique G3-Rezepte-P2-1)
// --------------------------------------------------------------------------
// Ein Baustein fuer Rezept (Leseblatt, Detailspalte) und Mahlzeit-Dialog. Er
// ersetzt das Faktorfeld "Zutaten skalieren" (Schritt 0,1), das nur mit
// gewaehltem Rezept wirkte und sonst still blieb.
const stepper = await import('../public/utils/servings-stepper.ts');
const scale = await import('../public/utils/scale-quantity.ts');

test('Portionen: der Faktor ist Wahl durch gespeicherte Portionen, ohne Portionen die Wahl selbst', () => {
  assert.equal(scale.servingsFactor(4, 8), 2);
  assert.equal(scale.servingsFactor(4, 2), 0.5);
  assert.equal(scale.servingsFactor(null, 1.5), 1.5, 'ohne gespeicherte Zahl in Vielfachen');
  assert.equal(scale.servingsFactor(4, 0), 1, 'kein Faktor 0');
  const out = scale.scaledIngredients([{ name: 'Mehl', quantity: '200 g' }, { name: 'Salz', quantity: 'eine Prise' }, { name: 'Ei', quantity: null }], 2);
  assert.deepEqual(out.map((i) => i.quantity), ['400 g', 'eine Prise', null], 'Zahl umgerechnet, Text unveraendert, leer bleibt leer');
});

test('Portionen: der Stepper nennt Portionen oder Menge, steht im Wert und sperrt an der Grenze', () => {
  const mit = stepper.servingsStepperHtml({ id: 'p', base: 4, value: 1 });
  assert.match(mit, /role="group"\s+aria-labelledby="p-label" data-servings-stepper/);
  assert.match(mit, /<span class="servings-stepper__label" id="p-label">recipes\.servingsLabel<\/span>/);
  assert.match(mit, /<output class="servings-stepper__value" aria-live="polite">1<\/output>/, 'der Wert steht zwischen den Knoepfen');
  assert.match(mit, /data-servings-step="-1"\s+aria-label="recipes\.servingsFewer" disabled/, 'an der Untergrenze ist Minus gesperrt');
  assert.doesNotMatch(mit, /data-servings-step="1"[^>]*disabled/);
  const ohne = stepper.servingsStepperHtml({ id: 'q', base: null });
  assert.match(ohne, /recipes\.servingsMultipleLabel/, 'ohne Portionen heisst er Menge');
  assert.match(ohne, /recipes\.servingsTimes\{&quot;value&quot;:&quot;1&quot;\}/, 'und zeigt den Faktor (escaped)');
  assert.match(ohne, /aria-label="recipes\.servingsLess"/);
});

test('Portionen: der Mahlzeit-Dialog traegt den Stepper, sobald ein Rezept die Zeilen fuellt', async () => {
  // Stepper, Mengen und Formular der Rezepte: test-recipes-page.js.
  const recipes = [{ id: 7, title: 'Eintopf', source: 'native', servings: 2, meal_types: ['dinner'], ingredients: [{ name: 'Linsen', quantity: '200 g' }] }];
  await withMeals({ recipes }, async (page) => {
    const { mealsHooks } = await import('../public/pages/meals/state.ts');
    mealsHooks.openMealModal?.(/** @type {any} */ ({ mode: 'create', date: '2026-10-05', mealType: 'dinner' }));
    const { panel } = page.openDialog();
    const slot = one(panel, '#modal-servings-slot');
    assert.deepEqual([slot.hidden, slot.children.length], [true, 0], 'ohne Rezept kein Feld ohne Wirkung');
    const select = /** @type {any} */ (one(panel, '#modal-recipe-id'));
    select.value = '7';
    select.dispatchEvent({ type: 'change', bubbles: true });
    assert.equal(slot.hidden, false);
    assert.equal(one(slot, '[data-servings-stepper] output').textContent, '2', 'die Portionen des Rezepts');
    one(slot, '[data-servings-step="1"]').click();
    assert.equal(/** @type {any} */ (one(panel, '.ingredient-row__qty')).value || one(panel, '.ingredient-row__qty').getAttribute('value'), '300 g', 'drei statt zwei Portionen');
    // The duration of the meal (#2676) is the one number field the dialog has.
    const numbers = panel.querySelectorAll('input[type="number"], input[inputmode="decimal"], #modal-recipe-scale');
    assert.deepEqual([...numbers].map((/** @type {any} */ field) => field.id), ['modal-duration'], 'kein Faktorfeld daneben');
    assert.deepEqual(panel.querySelectorAll('.form-group[style], .form-field[style]').map((el) => el.getAttribute('style')).filter((v) => /display|align/.test(String(v))), [], 'kein Formfeld legt sich per Inline-Stil');
  });
  for (const file of readdirSync(new URL('../public/locales/', import.meta.url))) {
    const { recipes: r, meals: m } = JSON.parse(readFileSync(new URL(`../public/locales/${file}`, import.meta.url), 'utf8'));
    for (const key of ['servingsLabel', 'servingsMultipleLabel', 'servingsTimes', 'servingsFewer', 'servingsMore', 'servingsLess', 'servingsMoreMultiple', 'servingsHint', 'servingsInvalid']) {
      assert.ok(r?.[key], `${file}: recipes.${key}`);
    }
    assert.equal(m?.recipeScaleLabel, undefined, `${file}: meals.recipeScaleLabel ist tot`);
  }
});
