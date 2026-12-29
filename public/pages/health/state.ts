/**
 * Module state of the health page that more than one part reads or writes, and the
 * hooks through which a lower part reloads or draws an area of a higher one.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import type { HealthHooks, HealthPageState } from './types.ts';

export const healthState: HealthPageState = {
  _container: null,

  // Sichtbarkeit des Zyklus-Tabs. Zwei Schalter greifen ineinander: der Haushalt
  // erlaubt ihn (Settings → Module → Gesundheit, Admin), und jede Person kann ihn
  // für sich abwählen (Settings → Persönlich → Gesundheit, #760). `_effective` ist
  // die bereits verrechnete Sicht - der Client verrechnet sie NICHT selbst nach,
  // damit die Regel an genau einer Stelle steht. Default an, damit Bestandskonten
  // ihr Verhalten behalten; wird in render() aus /preferences aufgefrischt.
  cycleEnabled: true,

  fastingEnabled: false,

  // Die persoenliche Standard-Sichtbarkeit je Bereich (#958). Wie `careFor`
  // einmal je Seitenaufruf geladen und von allen vier Tabs geteilt: sie haengt an
  // der Person, nicht am Tab.
  //
  // SPARSE wie serverseitig - was hier fehlt, ist 'private'. Faellt die Abfrage
  // aus, bleibt die Karte leer und jedes Formular steht auf 'privat': der engere
  // Wert ist der richtige Ausgang, wenn man die Wahl gerade nicht kennt.
  visibilityDefaults: {},

  // Personen, für die diese Person eintragen darf (#584). Einmal je Seitenaufruf
  // geladen und für alle Tabs geteilt - die Betreuung hängt am Nutzer, nicht am Tab.
  careFor: [],

  // Routen-basierter Kontext-FAB: die Primäraktion folgt der aktiven Health-Route.
  // SEIT R24 IN JEDER ANSICHT (E9, Ulas 2026-10-28): auf der Uebersicht
  // „+ Erfassen" mit einem Auswahlmenue (Messwert, Training, Einnahme, Zyklus),
  // im Zyklus „+ Tag" (Tag protokollieren). Vorher stand dort kein Knopf, und
  // die Kapsel trug mobil einen leeren Platz unten rechts - genau dort, wo Casey
  // sucht (Critique G5 P1-1, G0 P2-2).
  _fab: null,

  // Was der FAB im Fasten kann - pages/health-fasting.js meldet es nach jedem
  // Zeichnen (mountFasting onIntent), bis dahin ausgeblendet.
  fastingIntent: { canStart: false, start: null },

  /**
   * DER FAB-PLATZ STEHT (R24, Critique G5 P2-3). Angedockt traegt der Knopf je
   * Bereich ein anderes Nomen („Messwert", „Befund", „Fasten starten"), und die
   * Personenwahl links daneben sprang bei jedem Bereichswechsel seitlich (1440:
   * x 1008-1167). Der Platz bekommt die Breite seines laengsten Nomens - einmal
   * gemessen am angedockten Knopf selbst, im selben Frame zurueckgesetzt.
   */
  _fabSlotKey: '',

  md: null,

  _panelsHost: null,

  _activeArea: null,
  _wantedArea: null,

  // Scrollstand der Übersicht (schmal): wer aus einem Bereich zurückkommt, steht
  // wieder dort, wo er die Liste verlassen hat - nicht oben.
  _overviewScroll: 0,

  // Kam der Bereich schmal von der Übersicht (Push)? Dann ist „‹ Gesundheit" ein
  // Schritt zurück in der History - wie Apples Zurück-Knopf - und kein neuer
  // Eintrag, der beim nächsten Zurück wieder im Bereich landet.
  _pushedFromOverview: false,

  /* DER DETAILKOPF NENNT DEN BEREICH (R14 P6, A8 P2-2). Am Desktop stand
   * rechts nur das Panel, sein Titel sr-only - nur die Markierung links sagte,
   * wo man ist. Jetzt traegt die Spalte den Kopf der anderen Split-Views
   * (Aufgaben, Kontakte, Rezepte): Siegel des Bereichs und Name; die
   * Personenwahl steht seit R23 im Seitenkopf (health-hoist.js). Der sichtbare
   * Name ist fuer Screenreader stumm - das Panel
   * darunter traegt dieselbe Ueberschrift als sr-only-h2, die Gliederung
   * bleibt eine. */
  _detailHead: null,

  /* DIE "HEUTE"-REGION SPRINGT NICHT INS BILD (R18, Ursache zu #1770).
   *
   * Die Region vor der Bereichsliste war leer und per `:has()` auf
   * `display: none`, bis die Uebersicht geladen und ihre Karten umgezogen waren
   * (health-hoist.js). Dann erschien sie mit rund 480px auf einmal: die
   * Bereichsliste rutschte bei 390x844 von y=81 auf y=577, Layout-Shift 0,58
   * (drei Laeufe). Wer in dem Moment eine Bereichszeile antippen wollte, traf
   * eine andere.
   *
   * Auf dem Telefon steht die Region deshalb vom ersten Bild an, mit einem
   * Skelett in der Form dessen, was kommt: Personen-Pille, "Heute faellig",
   * "Schnell erfassen". Die Hoehe der Karten haengt an den Daten (wie viele
   * Einnahmen heute faellig sind), also merkt sich das Modul die zuletzt
   * gemessene Hoehe - beim zweiten Aufruf der Sitzung passt das Skelett genau,
   * beim ersten steht die Liste ohnehin schon unter dem Falz.
   *
   * `_priorityPending` gilt nur, solange Inhalt ERWARTET wird: am Tablet und am
   * Desktop zieht nichts in die Region, dort bleibt sie weg (keine leere
   * Landmarke), und nach einem Ladefehler faellt die Marke ebenfalls. */
  _priorityPending: false,

  _priorityHeight: 0,

  /* Baut ein Panel neu (Personenwechsel, Speichern), steht seine frische Pille
   * wieder im Panel - EIN Beobachter holt sie an ihren Ort, statt dass jede der
   * neun Ansichten daran denken muss. */
  _hoistObserver: null,

  _hoistQueued: false,

  // Jeder Seitenaufbau zaehlt weiter: eine Antwort aus einem verlassenen
  // Aufbau schreibt nicht in die Liste des neuen.
  _statusGen: 0,

  // Die Zeilen laden erst, wenn die Liste zu sehen ist (Split oder Uebersicht):
  // wer mobil direkt in einen Bereich springt, sieht sie nicht.
  _statusesRequested: false,

  /* DIE LISTE ERSCHEINT MIT IHREN STATUS (R24 S13, S12-F3). Ein Name allein
   * steht mittig in seiner Zeile (R18, #1770), und mit dem Status, der nach ihm
   * ankommt, rueckte er um eine halbe Zeile hoch - Eintritt am Desktop: Shift
   * 0,0015-0,0024 an fuenf Namen. Dieselbe Antwort wie R22 D4 fuer die Heute-
   * Region: die Liste haelt ihren Platz unsichtbar (`data-health-status-pending`,
   * health.css), bis die ERSTE Runde der Status steht - die eigenen Abrufe und,
   * wo sie drei davon liefert, die Uebersicht -, und erscheint dann einmal an
   * ihrem Ort. Spaetere Runden (Personenwahl, Speichern) zeigen die Liste
   * schon; dort ist es eine Antwort auf eine Handlung. */
  _statusRevealPending: false,

  // Die erste Runde laeuft: { loading, overview } - wartet sie noch auf ihre
  // Abrufe, und braucht sie dafuer die Uebersicht?
  _statusReveal: null,

  // Die Frist der ersten Runde. Sie gilt, bis die Liste wirklich erscheint: auch
  // wenn die eigenen Abrufe fertig sind, kann die Uebersicht noch fehlen.
  _statusRevealTimer: 0,

  // Das angemeldete Konto der Seite (render/update), fuer die Personenliste.
  healthUser: null,

  /* Die Kachel sagt mobil „oeffnet ein Blatt" statt „ist gewaehlt". Wechselt
   * das Fenster die Telefon-Grenze (Drehen), zeichnen die Kacheln neu - EIN
   * Beobachter fuer die Lebenszeit des Moduls, der nur zeichnet, solange die
   * Ansicht haengt. */
  _phoneQuery: null,

  prnTicker: null,

  cycleTodayMedia: null,
};

/** Functions of a higher part that a lower part calls; index.ts installs them. */
export const healthHooks: HealthHooks = {
  reloadVitals: null,
  reloadVitalsAfterSave: null,
  deleteVitalWithUndo: null,
  renderVitalsShell: null,
  retryVitals: null,
  reloadMedViews: null,
  reloadMeds: null,
  renderMedsShell: null,
  reloadLabs: null,
  refreshLabs: null,
  renderLabsShell: null,
  reloadActivity: null,
  renderActivityShell: null,
  reloadPrevention: null,
  renderPreventionShell: null,
  reloadNutrition: null,
  renderNutritionShell: null,
  reloadCycle: null,
  renderCycleShell: null,
  reloadOverview: null,
  renderOverviewShell: null,
};
