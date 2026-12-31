/**
 * Health structure guard.
 *
 * Sichert die modulare Aufteilung von server/routes/health.js: der Orchestrator
 * muss dieselbe {Methode, Pfad}-Routentabelle ergeben (EXPECTED weiter unten,
 * inklusive der neun Vorsorge-Routen aus prevention.js - keine feste Zahl
 * hier, main waechst an anderer Stelle weiter), und die
 * Tab-Cluster-Router müssen zusammen exakt diese Routen ergeben
 * (keine verlorene/doppelte Route). Fängt ab, dass ein Cluster-Router still nicht
 * gemountet wird oder eine Route beim Umbau verloren geht/umbenannt wird.
 *
 * Dazu ein Scope-Guard (#884): ein abhängiger Datensatz - Zeitplan, Dosis-
 * Eintrag, Analyt - darf sein Schreibrecht nur über `writableChild()` aus
 * server/authorize/care.ts beziehen. Ein handgeschriebenes `m.user_id = ?` sieht daneben
 * harmlos aus und schneidet die Betreuung (#584) still weg: anlegen ging,
 * wegräumen nicht. Der Guard ist deshalb eine Regel und keine Liste bekannter
 * Stellen - eine neue Route mit demselben Griff fällt sofort auf.
 *
 * Der Verhaltensbeweis liegt in den funktionalen Suiten (test:health-api,
 * test:health-vitals, test:health-meds, test:health-labs, test:health-activity,
 * test:health-cycle, test:health-overview, test:health-nav,
 * test:medication-scheduler); dieser Guard pinnt nur die Struktur.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import healthRouter from '../server/routes/health.js';

import vitalsRouter from '../server/routes/health/vitals.js';
import medicationsRouter from '../server/routes/health/medications.js';
import labsRouter from '../server/routes/health/labs.js';
import activitiesRouter from '../server/routes/health/activities.js';
import exportRouter from '../server/routes/health/export.js';
import cycleRouter from '../server/routes/health/cycle.js';
import cycleFeedRouter from '../server/routes/health/cycle-feed.js';
import caregiversRouter from '../server/routes/health/caregivers.js';
import visibilityDefaultsRouter from '../server/routes/health/visibility-defaults.js';
import fastingRouter from '../server/routes/health/fasting.js';
import preventionRouter from '../server/routes/health/prevention.js';
import nutritionRouter from '../server/routes/health/nutrition.js';
import summaryRouter from '../server/routes/health/summary.ts';

/** Sammelt rekursiv alle {METHOD path}-Paare eines Express-Routers (inkl. gemounteter Sub-Router). */
function collectRoutes(router) {
  const out = [];
  const walk = (stack) => {
    for (const layer of stack) {
      if (layer.route) {
        const p = layer.route.path;
        const methods = layer.route.methods || (layer.route.route && layer.route.route.methods) || {};
        for (const m of Object.keys(methods)) {
          if (m === '_all') continue;
          out.push(`${m.toUpperCase()} ${p}`);
        }
      } else if (layer.handle && Array.isArray(layer.handle.stack)) {
        walk(layer.handle.stack);
      }
    }
  };
  walk(router.stack);
  return out;
}

const EXPECTED = [
  // vitals
  'GET /vitals',
  'POST /vitals',
  'POST /vitals/import',
  'PATCH /vitals/:id',
  'DELETE /vitals/:id',
  // medications + schedules + logs
  'GET /medications',
  'POST /medications',
  'PATCH /medications/:id',
  'DELETE /medications/:id',
  'GET /medications/:id/schedules',
  'POST /medications/:id/schedules',
  'PATCH /schedules/:id',
  'DELETE /schedules/:id',
  'GET /medications/:id/logs',
  'GET /logs',
  'POST /medications/:id/logs',
  // Korrigieren und Zuruecknehmen (#701): take/skip waren zwei Einbahnstrassen,
  // und die falsche Uhrzeit stand auch im Export.
  'PATCH /logs/:id',
  'DELETE /logs/:id',
  // Der Rueckweg des Toasts (R23, D6): Eintrag UND Bestand zurueck.
  'POST /logs/:id/undo',
  'POST /logs/:id/take',
  'POST /logs/:id/skip',
  // labs + results
  'GET /labs',
  'GET /labs/:id',
  'POST /labs',
  'PATCH /labs/:id',
  'DELETE /labs/:id',
  'POST /labs/:id/results',
  'PATCH /results/:id',
  'DELETE /results/:id',
  // activities
  'GET /activities',
  'POST /activities',
  'POST /activities/import',
  'PATCH /activities/:id',
  'DELETE /activities/:id',
  // CSV-Übersichts-Exporte
  'GET /export/vitals',
  'GET /export/activities',
  'GET /export/labs',
  'GET /export/meds-logs',
  // cycle
  'GET /cycle/periods',
  'POST /cycle/periods',
  'PATCH /cycle/periods/:id',
  'DELETE /cycle/periods/:id',
  'GET /cycle/logs',
  'POST /cycle/logs',
  'DELETE /cycle/logs/:id',
  'GET /cycle/settings',
  'PUT /cycle/settings',
  'PATCH /cycle/visibility',
  'POST /cycle/import',
  'GET /export/cycle',
  // Zyklus-ICS-Feed-Token (Migration 180)
  'GET /cycle/feed',
  'POST /cycle/feed/regenerate',
  'DELETE /cycle/feed',
  // Betreuung (#584): wer darf fuer wen eintragen
  'GET /caregivers/me',
  'GET /caregivers',
  'PUT /caregivers/:subjectId',
  // Persoenliche Standard-Sichtbarkeit je Bereich (#958)
  'GET /visibility-defaults',
  'PUT /visibility-defaults',
  'PATCH /visibility-defaults/apply',
  // fasting
  'GET /fasting',
  'POST /fasting',
  'GET /fasting/state',
  'GET /fasting/history',
  'GET /fasting/stats',
  'GET /fasting/settings',
  'PUT /fasting/settings',
  'POST /fasting/acknowledge-safety',
  'PATCH /fasting/:id',
  'DELETE /fasting/:id',
  'POST /fasting/:id/finish',
  'GET /export/fasting',
  // Vorsorge & Impfungen
  'GET /prevention/records',
  'POST /prevention/records',
  'PATCH /prevention/records/:id',
  'DELETE /prevention/records/:id',
  'GET /prevention/types',
  'POST /prevention/types',
  'PATCH /prevention/types/:id',
  'DELETE /prevention/types/:id',
  'GET /prevention/due',
  // Naehrwerte (#1326): Tagesziel, Tagebuch und die Tagesbilanz daraus
  'GET /nutrition/targets',
  'PUT /nutrition/targets',
  'GET /nutrition/entries',
  'POST /nutrition/entries',
  'POST /nutrition/entries/from-recipe',
  'PATCH /nutrition/entries/:id',
  'DELETE /nutrition/entries/:id',
  'GET /nutrition/summary',
  'GET /export/nutrition',
  // One answer for all areas (#2360)
  'GET /summary',
];

test('Orchestrator ergibt exakt die erwartete Routentabelle', () => {
  const actual = collectRoutes(healthRouter).sort();
  assert.deepEqual(actual, [...EXPECTED].sort());
  // EXPECTED.length statt einer hartcodierten Zahl (Review-Runde 2 an #1256):
  // main waechst an anderer Stelle weiter, ein fester Literal-Wert hier faellt
  // dem zum Opfer, ohne dass diese Datei etwas damit zu tun haette. Das
  // deepEqual oben pinnt die Tabelle ohnehin exakt - die abgeleitete Form
  // ueberlebt main, das feste Literal nicht.
  assert.equal(actual.length, EXPECTED.length);
});

test('die Cluster-Router zusammen ergeben genau die Orchestrator-Routen (keine verlorene/doppelte Route)', () => {
  const perModule = [
    vitalsRouter, medicationsRouter, labsRouter, activitiesRouter, exportRouter, cycleRouter,
    cycleFeedRouter, caregiversRouter, visibilityDefaultsRouter, fastingRouter, preventionRouter,
    nutritionRouter, summaryRouter,
  ].flatMap(collectRoutes);
  // keine Route kommt in mehr als einem Cluster-Router vor
  const seen = new Set();
  for (const r of perModule) {
    assert.ok(!seen.has(r), `Route ${r} kommt in mehreren Cluster-Routern vor`);
    seen.add(r);
  }
  assert.deepEqual(perModule.sort(), collectRoutes(healthRouter).sort());
});

test('Default-Export ist ein montierbarer Router', () => {
  assert.equal(typeof healthRouter, 'function', 'default export ist kein Router');
});

// Scope (#884): kein handgeschriebenes `<alias>.user_id = ?` in den Health-Routen haelt
// die Lint-Regel HEALTH-SCOPE (F16).
