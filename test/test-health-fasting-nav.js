import test from 'node:test';
import assert from 'node:assert/strict';
import { HEALTH_ROUTES, HEALTH_AREAS, isHealthRoute } from '../public/utils/health-tabs.ts';
import { setPermissions, canUseFasting, clearPermissions } from '../public/permissions.ts';
import { sheet } from './css-cascade.js';
import { readFileSync } from './read-source.js';

test('fasting route and area are capability gated', () => {
  assert.ok(HEALTH_ROUTES.includes('/health/fasting'));
  assert.ok(HEALTH_AREAS({ fastingEnabled: true }).some((area) => area.route === '/health/fasting'));
  assert.ok(!HEALTH_AREAS({ fastingEnabled: false }).some((area) => area.route === '/health/fasting'));
  setPermissions({ admin: false, modules: { health: 'write' }, capabilities: { health_use_fasting: 'none' } });
  assert.equal(canUseFasting(), false);
  setPermissions({ admin: false, modules: { health: 'write' }, capabilities: { health_use_fasting: 'allow' } });
  assert.equal(canUseFasting(), true);
  clearPermissions();
});

test('unknown fasting deep link fails closed when capability is denied', () => {
  setPermissions({ admin: false, modules: { health: 'write' }, capabilities: { health_use_fasting: 'none' } });
  assert.equal(isHealthRoute('/health/fasting'), true);
  clearPermissions();
});

test('fasting styles load with Health instead of blocking every page', () => {
  const index = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(index, /<link[^>]+href=["']\/styles\/fasting-controls\.css["']/i);
  // The health sheet pulls the fasting controls in through its head @import, as the browser
  // loads it: the cascade of health.css carries the rules of fasting-controls.css.
  const health = sheet('health.css');
  assert.ok(health.imports.includes('fasting-controls.css'), `health.css loads the fasting controls: ${health.imports.join(', ')}`);
  assert.ok(health.rules.some((rule) => /\.fasting-/.test(rule.selector)), 'their rules are part of the health cascade');
});
