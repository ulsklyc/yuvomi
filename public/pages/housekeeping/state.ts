/**
 * The data state of the housekeeping page (`state`, the name the tests reach), the module state that
 * more than one part reads or writes (`housekeepingState`), and the hooks through which a lower part
 * redraws the page or opens a dialog of a higher one.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { todayKey } from '/shared/date.js';
import type { HousekeepingHooks, HousekeepingModuleState, HousekeepingPageState } from './types.ts';

export const state: HousekeepingPageState = {
  tab: 'dashboard',
  dashboard: null,
  tasks: [],
  reports: [],
  visitReport: null,
  // Monat des Berichte-Tabs (#1137); null folgt dem laufenden Monat.
  reportMonth: null,
  currentMonth: null,
  recentVisits: [],
  templates: [],
  worker: null,
  workers: [],
  workerAvatar: undefined,
  selectedStaffId: null,
  staffLogMonth: todayKey().slice(0, 7),
  staffVisits: [],
  currency: 'EUR',
  // Vom Server (`can_manage` an GET /workers): darf dieser Nutzer Profile
  // anlegen und bearbeiten? Siehe `mayManageWorkers()`.
  canManageWorkers: false,
};

/** The module fields of the page that more than one render reads or writes. */
export const housekeepingState: HousekeepingModuleState = {
  /* NUR DIE JUENGSTE ANTWORT SCHREIBT DEN SEITENZUSTAND (Review zu #1475).
   * Jede Aktion laedt ueber loadData() nach, und zwei davon koennen sich
   * ueberholen: Erledigen laedt nach der Quittung nach, und tippt jemand
   * derweil auf „Rueckgaengig", startet dessen Neuladen spaeter, kommt aber
   * womoeglich frueher an. Die aeltere Antwort traegt dann den erledigten
   * Stand und schrieb ihn ueber den zurueckgenommenen. Wie beim Bericht (#1174)
   * entscheidet der START des Abrufs: sobald ein spaeteres Neuladen gestartet
   * ist, ist jede fruehere Antwort ueberholt - nicht erst, wenn das spaetere
   * ankommt. Sonst gewann die aeltere, wenn das juengere scheiterte, und zeigte
   * den erledigten Stand ueber dem erfolgreich zurueckgenommenen (Codex an
   * #1476). */
  loadDataSeq: 0,
  // Kontext-FAB: folgt dem aktiven Tab. „Aufgaben" legt eine Aufgabe an (Dialog
  // mit Vorlagen und Formular), „Personal" eine Person; „Übersicht"/„Berichte"
  // haben keine Erstellen-Aktion → FAB dort ausgeblendet.
  //
  // DAS NOMEN FUER DEN DESKTOP-KOPF STEHT SCHON BEIM ANLEGEN AM KNOPF. Der
  // Router dockt ihn genau einmal an (dockFabIntoToolbar, nach dem Rendern) und
  // nur, wenn `data-dock-label` da ist - ein Tab ohne Aktion, der beim ersten
  // Bild offen ist, darf es deshalb nicht loeschen, sonst schwebte der Knopf am
  // Desktop fuer den Rest des Besuchs.
  fab: null,
  /* Aufgaben, deren Loeschen noch im Rueckgaengig-Fenster steht. Der Server
   * kennt sie bis zum Ablauf weiter, und jede andere Handlung der Seite laedt
   * ueber loadData() nach - ohne diese Liste stuende die gerade geloeschte Zeile
   * nach dem naechsten Abhaken wieder da, obwohl ihr Toast noch laeuft. */
  pendingTaskDeletes: new Set(),
  reportPeriodMedia: null,
  reportPeriodMediaHandler: null,
  reportMonthRequest: 0,
  /* Welcher Bericht gilt, entscheidet der START seines Abrufs, nicht die Art
   * (#1174). Schritte und Neuladen ziehen dieselbe Nummer, und angewandt wird nur
   * eine Antwort, die spaeter gestartet ist als der Bericht, der gerade gilt.
   * Vorher verwarf loadData() seine Antwort, sobald irgendein Schritt BEGONNEN
   * hatte - auch einer, der danach scheiterte: der Bericht fiel auf den Stand vor
   * dem Bezahlen zurueck. Umgekehrt ueberschrieb ein vor der Aktion gestarteter
   * Schritt das spaetere Neuladen. Beides faengt der Startzeitpunkt. */
  reportFetchSeq: 0,
  appliedReportSeq: 0,
  // Nummer des juengsten Schritts, solange er laeuft; ein ueberholter Schritt
  // raeumt sie nicht, und ein veralteter Wert ist kleiner als jedes spaetere Neuladen.
  reportStepInFlight: 0,
};

/**
 * Functions of a higher part that a lower part calls; index.ts installs them when it loads,
 * before render() can run. Until then each one does nothing.
 */
export const housekeepingHooks: HousekeepingHooks = {
  renderTasks: () => {},
  openTaskCreateModal: () => {},
  openTaskEditModal: () => {},
  openVisitEditModal: () => {},
  openVisitReportModal: () => {},
  openStaffModal: () => {},
  renderCurrentTab: () => {},
};
