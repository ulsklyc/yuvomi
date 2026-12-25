/**
 * Modul: Category-Manager-Test
 * Zweck: Verdrahtung der Seiten mit der generischen Komponente (Budget, Notizen) und ihr Blatt.
 *        Was die Komponente tut, messen test:managers-browser und test-category-manager-lifecycle.js
 * Ausführen: node test/test-category-manager.js
 */
import { eachRule } from './css-rules.js';
import { pageSource } from './page-files.js';
import { readFileSync } from './read-source.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (err) { console.error(`  ✗ ${name}: ${err.message}`); failed++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'Assertion fehlgeschlagen'); }

console.log('\n[Category-Manager-Test]\n');

const compCss = readFileSync(new URL('../public/styles/category-manager.css', import.meta.url), 'utf8');
const settingsCss = readFileSync(new URL('../public/styles/settings.css', import.meta.url), 'utf8');
// The page as one text: notes.js until phase 4, the folder notes/ since (page-files.js).
const notesPage = pageSource('notes');

test('Notizen aktualisieren sich nach Manager-Mutationen über das Aenderungs-Ereignis', () => {
  // Ein Weg, nicht zwei: die Notizen haengen wie die sechs uebrigen Aufrufer am
  // Ereignis. Das `detail` traegt dabei, was der Refresh fuer sein optimistisches
  // Entfernen braucht - `_notifyChanged({ action: 'delete', key })` beim Loeschen,
  // sonst `{}`, worauf `refresh` auf den vollen Nachladen faellt.
  const managerFn = notesPage.match(/function openNoteCategoryManager\(\)[\s\S]*?\n\}/)?.[0] || '';
  assert(/addEventListener\('category-manager-changed', \(e\) => refresh\(e\.detail\)\)/.test(managerFn),
    'Notizen muessen ihren Refresh an das Ereignis haengen und das detail durchreichen');
  // Der Grund, aus dem #1066 dieselbe Regel als Wachhund ueber ALLE Aufrufer
  // gelegt hat: der Loeschdialog schliesst das Modal vor dem DELETE.
  assert(!/removeEventListener\('category-manager-changed'/.test(managerFn),
    'der Notes-Refresh darf nicht mit dem vor DELETE laufenden Modal-Cleanup verschwinden');
});

const budgetPage = pageSource('budget');
test('Budget importiert die generische Komponente', () => {
  assert(/components\/category-manager\/index\.ts/.test(budgetPage), 'budget.js muss die Komponente importieren');
  assert(/yuvomi-category-manager/.test(budgetPage), 'budget.js muss das Element verwenden');
});
test('Notizen importieren die generische Komponente auch beim direkten Seitenaufruf', () => {
  assert(/components\/category-manager\/index\.ts/.test(notesPage), 'notes.js muss die Komponente importieren');
  assert(/yuvomi-category-manager/.test(notesPage), 'notes.js muss das Element verwenden');
});
test('Notiz-Kategorien nutzen eine gemeinsame scope-fähige Eingabe und Scope-Icons', () => {
  assert(/unifiedAdd:\s*true/.test(notesPage), 'Notizen müssen genau eine gemeinsame Add-Eingabe konfigurieren');
  assert(/groupField:\s*'scope'/.test(notesPage), 'Notizen müssen scope als Gruppen- und Request-Feld konfigurieren');
  assert(/rowIconResolver/.test(notesPage), 'Notizen müssen persönliche und Haushaltskategorien per Icon unterscheiden');
  assert(/addScopeHelpKey/.test(notesPage), 'Die Scope-Wahl braucht einen erklärenden Tooltip');
});
test('Notiz-Kategorie-Picker und Manager verwenden den gemeinsamen Namensvertrag', () => {
  assert(
    /import\s*\{\s*NOTE_CATEGORY_NAME_MAX_LENGTH\s*\}\s*from\s*'\/shared\/note-category-name\.(?:js|ts)'/.test(notesPage),
    'notes.js muss den gemeinsamen Namensvertrag importieren',
  );
  assert(
    /id="note-category-search"\s+maxlength="\$\{NOTE_CATEGORY_NAME_MAX_LENGTH\}"/.test(notesPage),
    'Der Picker muss maxlength aus dem gemeinsamen Vertrag lesen',
  );
  assert(
    /addMaxLength:\s*NOTE_CATEGORY_NAME_MAX_LENGTH/.test(notesPage),
    'Der Manager muss addMaxLength aus dem gemeinsamen Vertrag lesen',
  );
});
test('Scope-Tooltip und Berechtigungs-Einzüge funktionieren auch in RTL-Sprachen', () => {
  assert(/inset-inline-end:\s*0/.test(compCss), 'Tooltip muss logisch am Inline-Ende verankert sein');
  const rules = [...eachRule(settingsCss)];
  // Seit R24 (E11) ruecken Widgets und Zusatzrechte gemeinsam in der
  // aufgeklappten Zeile ein (`.perm-modgroup__more`).
  const more = rules.find((rule) => rule.selector === '.perm-modgroup__more' && !rule.at.length)?.body || '';
  assert(/padding-inline-start:\s*var\(--space-4\)/.test(more), 'Einzug der aufgeklappten Zeile muss logisch sein');
  assert(!/padding-left\s*:|margin-left\s*:/.test(more), 'kein physischer Einzug');
});
test('Budget konfiguriert basePath /budget/categories und Gruppen', () => {
  assert(/configure\(/.test(budgetPage), 'configure() muss aufgerufen werden');
  assert(/\/budget\/categories/.test(budgetPage), 'basePath /budget/categories nötig');
  assert(/supportsSubcategories:\s*true/.test(budgetPage), 'Subkategorien müssen aktiviert sein');
});
test('Budget fragt die Kategorienliste in der Oberflaechensprache an (#1859)', () => {
  // Die Verdrahtung, nicht die Option: die Komponente kann `localizedLabels`
  // richtig umsetzen und Budget sie trotzdem nicht setzen. Kommentare fallen
  // vorher weg, damit die Begruendung im Quelltext den Test nicht gruen haelt.
  const fn = budgetPage.match(/function openCategoryManager\(\)[\s\S]*?\n\}/)?.[0] || '';
  const code = fn.replace(/\/\/.*$/gm, '');
  assert(/basePath:\s*'\/budget\/categories'/.test(code), 'openCategoryManager() nicht gefunden');
  assert(/localizedLabels:\s*true/.test(code), 'Budget muss localizedLabels: true setzen');
});
test('Budget reagiert auf category-manager-changed', () => {
  assert(/category-manager-changed/.test(budgetPage), 'Listener auf category-manager-changed nötig');
});

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
