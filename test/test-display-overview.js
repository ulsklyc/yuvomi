/**
 * Test: Per-display overview arrangement (#1833)
 *
 * Covers the server endpoints (`GET`/`PUT /api/v1/displays/:id/overview`,
 * `has_custom_overview` in `GET /api/v1/displays`, `sync_config` cleanup on
 * `DELETE /api/v1/displays/:id`), access control, household-default isolation,
 * device revoke/re-pair persistence, and invalid input rejection.
 *
 * Run: npm run test:display-overview
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, cookieHeader } from './server-ready.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'display-overview',
  env: {
    SESSION_SECRET: 'test-display-overview-secret-min32chars',
    RATE_LIMIT_MAX_ATTEMPTS: '20',
    RATE_LIMIT_WINDOW_MS: '60000',
  },
});
const dbmod = await import('../server/db.js');
const db = dbmod.get();
const { DISPLAY_COOKIE } = await import('../server/services/display-accounts.js');

await fetch(`${BASE}/api/v1/auth/setup`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', display_name: 'Admin', password: 'adminpass123' }),
});

/** @param {string} username @param {string} password */
async function login(username, password) {
  const res = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, `login ${username}`);
  const cookie = cookieHeader(res.headers.get('set-cookie'));
  const me = await (await fetch(`${BASE}/api/v1/auth/me`, { headers: { Cookie: cookie } })).json();
  return { cookie, csrfToken: me.csrfToken };
}

/** @param {{ cookie: string, csrfToken: string }} session */
function as(session) {
  const headers = { 'Content-Type': 'application/json', Cookie: session.cookie, 'X-CSRF-Token': session.csrfToken };
  return async (/** @type {string} */ method, /** @type {string} */ path, /** @type {unknown} */ body = undefined) => {
    const res = await fetch(`${BASE}/api/v1${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
}

/** @param {string} token */
function asDisplay(token) {
  return async (/** @type {string} */ method, /** @type {string} */ path, /** @type {unknown} */ body = undefined) => {
    const res = await fetch(`${BASE}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: `${DISPLAY_COOKIE}=${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
}

/** @param {string} code */
async function pair(code) {
  const res = await fetch(`${BASE}/api/v1/displays/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  assert.equal(res.status, 201, `pair ${code}`);
  const match = String(res.headers.get('set-cookie') || '').match(new RegExp(`${DISPLAY_COOKIE}=([^;]+)`));
  assert.ok(match, 'display cookie set');
  return decodeURIComponent(match[1]);
}

const admin = as(await login('admin', 'adminpass123'));

test('display overview routes enforce access, non-display rejection, and atomic validation (#1833)', async () => {
  const d1 = (await admin('POST', '/displays', { display_name: 'Kitchen Own Layout' })).body.data;
  const d2 = (await admin('POST', '/displays', { display_name: 'Hall Follows Default' })).body.data;
  const d1Code = (await admin('POST', `/displays/${d1.id}/pairing-code`, {})).body.data.code;
  const d2Code = (await admin('POST', `/displays/${d2.id}/pairing-code`, {})).body.data.code;
  const disp1 = asDisplay(await pair(d1Code));
  const disp2 = asDisplay(await pair(d2Code));

  const memberRes = await admin('POST', '/auth/users', {
    username: 'ovmember', display_name: 'Overview Member', password: 'memberpass123', role: 'member',
  });
  assert.equal(memberRes.status, 201);
  const memberId = memberRes.body.user?.id ?? memberRes.body.data?.id;
  const member = as(await login('ovmember', 'memberpass123'));

  try {
    // Initially neither display has its own arrangement.
    const listBefore = (await admin('GET', '/displays')).body.data;
    assert.equal(listBefore.find((/** @type {any} */ d) => d.id === d1.id).has_custom_overview, false);
    assert.equal(listBefore.find((/** @type {any} */ d) => d.id === d2.id).has_custom_overview, false);

    // GET /displays/:id/overview returns effective layout + server-resolved display permissions.
    const getInit = await admin('GET', `/displays/${d1.id}/overview`);
    assert.equal(getInit.status, 200);
    assert.equal(getInit.body.data.id, d1.id);
    assert.equal(getInit.body.data.display_name, 'Kitchen Own Layout');
    assert.equal(getInit.body.data.dashboard_follows_default, true);
    assert.equal(typeof getInit.body.data.dashboard_today_glance, 'boolean');
    assert.ok(Array.isArray(getInit.body.data.dashboard_widgets));
    assert.equal(getInit.body.data.permissions.modules.calendar, 'read');
    assert.equal(getInit.body.data.permissions.modules.tasks, 'read');
    assert.equal(getInit.body.data.permissions.modules.rewards, 'read');
    assert.equal(getInit.body.data.permissions.widgets.weather, 'allow');
    assert.equal(getInit.body.data.permissions.modules.notes, 'none');
    assert.equal(getInit.body.data.permissions.modules.budget, 'none');
    assert.equal(getInit.body.data.permissions.widgets.calendar, 'allow');
    assert.equal(getInit.body.data.permissions.widgets.notes, 'none');
    assert.equal(getInit.body.data.permissions.widgets.budget, 'none');

    // Member and display credentials are refused; PUT /preferences stays 403 for displays.
    assert.equal((await member('GET', `/displays/${d1.id}/overview`)).status, 403);
    assert.equal((await member('PUT', `/displays/${d1.id}/overview`, { dashboard_today_glance: false })).status, 403);
    assert.equal((await disp1('GET', `/displays/${d1.id}/overview`)).status, 403);
    assert.equal((await disp1('PUT', `/displays/${d1.id}/overview`, { dashboard_today_glance: false })).status, 403);
    assert.equal((await disp1('PUT', '/preferences', { dashboard_widgets: [] })).status, 403);

    // Non-display account id (a member) and unknown id are rejected with 404.
    const nonDispGet = await admin('GET', `/displays/${memberId}/overview`);
    assert.equal(nonDispGet.status, 404);
    assert.equal(nonDispGet.body?.reason, 'displays_display_not_found');
    const nonDispPut = await admin('PUT', `/displays/${memberId}/overview`, { dashboard_today_glance: false });
    assert.equal(nonDispPut.status, 404);
    assert.equal(nonDispPut.body?.reason, 'displays_display_not_found');
    assert.equal(
      db.prepare('SELECT 1 FROM sync_config WHERE key = ?').get(`dashboard_today_glance:user:${memberId}`),
      undefined,
      'must never write into a member account',
    );
    assert.equal((await admin('GET', '/displays/987654/overview')).status, 404);
    assert.equal((await admin('PUT', '/displays/987654/overview', { dashboard_today_glance: false })).status, 404);
    assert.equal((await admin('GET', '/displays/not-an-id/overview')).status, 400);

    // Invalid payloads are refused with 400 and leave nothing written.
    assert.equal((await admin('PUT', `/displays/${d1.id}/overview`, {})).status, 400);
    assert.equal((await admin('PUT', `/displays/${d1.id}/overview`, { dashboard_widgets: [{ id: 'BAD!' }] })).status, 400);
    assert.equal((await admin('PUT', `/displays/${d1.id}/overview`, { dashboard_widgets: [{ id: 'calendar', order: 0 }, { id: 'calendar', order: 1 }] })).status, 400);
    assert.equal((await admin('PUT', `/displays/${d1.id}/overview`, { dashboard_today_glance: 'no' })).status, 400);
    assert.equal((await admin('PUT', `/displays/${d1.id}/overview`, { dashboard_widgets: [{ id: 'calendar', order: 0 }], dashboard_today_glance: 'no' })).status, 400);
    assert.equal(
      db.prepare('SELECT 1 FROM sync_config WHERE key = ?').get(`dashboard_widgets:user:${d1.id}`),
      undefined,
      'atomic write: invalid glance must not write widgets',
    );

    const memberBefore = (await member('GET', '/preferences')).body.data;
    const defaultBefore = (await admin('GET', '/preferences')).body.data.dashboard_widgets_default;

    // Save a custom overview for display 1.
    const ownLayout = [
      { id: 'weather', visible: true, order: 0, size: '2x1' },
      { id: 'calendar', visible: true, order: 1, size: '1x2', options: { limit: 8 } },
    ];
    const putRes = await admin('PUT', `/displays/${d1.id}/overview`, {
      dashboard_widgets: ownLayout,
      dashboard_today_glance: false,
    });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.body.data.dashboard_follows_default, false);
    assert.equal(putRes.body.data.dashboard_today_glance, false);
    assert.deepEqual(putRes.body.data.dashboard_widgets, ownLayout);

    // List reports has_custom_overview per display.
    const listAfter = (await admin('GET', '/displays')).body.data;
    assert.equal(listAfter.find((/** @type {any} */ d) => d.id === d1.id).has_custom_overview, true);
    assert.equal(listAfter.find((/** @type {any} */ d) => d.id === d2.id).has_custom_overview, false);

    // Display 1 gets its own layout; member and household default are unchanged.
    const d1Prefs = (await disp1('GET', '/preferences')).body.data;
    assert.deepEqual(d1Prefs.dashboard_widgets, ownLayout);
    assert.equal(d1Prefs.dashboard_today_glance, false);
    const memberAfter = (await member('GET', '/preferences')).body.data;
    assert.deepEqual(memberAfter.dashboard_widgets, memberBefore.dashboard_widgets);
    assert.equal(memberAfter.dashboard_today_glance, memberBefore.dashboard_today_glance);
    assert.deepEqual((await admin('GET', '/preferences')).body.data.dashboard_widgets_default, defaultBefore);

    // Publishing a household default changes display 2, not display 1.
    const householdLayout = [
      { id: 'tasks', visible: true, order: 0, size: '1x1' },
      { id: 'rewards', visible: true, order: 1, size: '1x1' },
    ];
    assert.equal((await admin('PUT', '/preferences', {
      dashboard_widgets_default: householdLayout,
      dashboard_today_glance_default: true,
    })).status, 200);
    assert.deepEqual((await disp1('GET', '/preferences')).body.data.dashboard_widgets, ownLayout);
    assert.equal((await disp1('GET', '/preferences')).body.data.dashboard_today_glance, false);
    assert.deepEqual((await disp2('GET', '/preferences')).body.data.dashboard_widgets, householdLayout);

    // Revoking and re-pairing keeps display 1's own layout.
    const d1Devices = (await admin('GET', '/displays')).body.data.find((/** @type {any} */ d) => d.id === d1.id).devices;
    assert.equal((await admin('POST', `/displays/${d1.id}/devices/${d1Devices[0].id}/revoke`, {})).status, 200);
    const newCode = (await admin('POST', `/displays/${d1.id}/pairing-code`, {})).body.data.code;
    const repaired = asDisplay(await pair(newCode));
    assert.deepEqual((await repaired('GET', '/preferences')).body.data.dashboard_widgets, ownLayout);
    assert.equal((await repaired('GET', '/preferences')).body.data.dashboard_today_glance, false);

    // Resetting display 1 with null deletes its keys and returns to the household default.
    const resetRes = await admin('PUT', `/displays/${d1.id}/overview`, {
      dashboard_widgets: null,
      dashboard_today_glance: null,
    });
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.body.data.dashboard_follows_default, true);
    assert.deepEqual(resetRes.body.data.dashboard_widgets, householdLayout);
    assert.equal(resetRes.body.data.dashboard_today_glance, true);
    assert.equal(
      (await admin('GET', '/displays')).body.data.find((/** @type {any} */ d) => d.id === d1.id).has_custom_overview,
      false,
    );
    assert.deepEqual((await repaired('GET', '/preferences')).body.data.dashboard_widgets, householdLayout);

    // Put custom layout back and verify DELETE cleans up sync_config rows.
    assert.equal((await admin('PUT', `/displays/${d1.id}/overview`, {
      dashboard_widgets: ownLayout,
      dashboard_today_glance: false,
    })).status, 200);
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM sync_config WHERE key LIKE '%:user:' || ?").get(String(d1.id)).n >= 2);
    assert.equal((await admin('DELETE', `/displays/${d1.id}`)).status, 200);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM sync_config WHERE key LIKE '%:user:' || ?").get(String(d1.id)).n,
      0,
      'deleting a display removes its sync_config rows',
    );
  } finally {
    await admin('PUT', '/preferences', { dashboard_widgets_default: null, dashboard_today_glance_default: null });
    await admin('DELETE', `/displays/${d1.id}`);
    await admin('DELETE', `/displays/${d2.id}`);
  }
});
