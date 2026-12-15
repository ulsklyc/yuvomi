/**
 * Golden master page: the inventory page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`) and the rows only it reads (`seed`).
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 11;

/** The rows of the seed below (the overview seed holds items 1-9). */
const CAR = '.list-row[data-id="11"] [data-action="open-detail"]';

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/inventory/index.js',
  style: '/styles/inventory.css',
  states: {
    // The desktop selects the first item itself: the laptop's detail stands in the pane
    // (its tracked date, warranty, photo, edit and delete). The member and the caregiver
    // draw this page byte for byte, the member also on the admin's laptop (measured):
    // both may change other people's items.
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    // Reads only: no tools menu, no add button, no edit or delete; a click on the laptop
    // draws the same page (measured).
    'member-read': { role: 'member_read' },
    // Writes, but sees no prices (no total, no value per row).
    'child': { role: 'child' },
    // No inventory right: the three reads answer 403. render() neither rejects nor logs.
    'member-none': { role: 'member_none' },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/inventory/items', { error: 'Internal server error.', code: 500 }, 500]],
    },
    // The first item: the empty list and its call to add one.
    'admin-empty': {
      role: 'admin',
      stubs: [['GET', '/api/v1/inventory/items', { data: [] }, 200]],
    },
    // The car: odometer, the service log as a chart with its table, a date with a distance.
    'admin-detail-vehicle': { role: 'admin', actions: [CAR] },
    'admin-detail-history-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/inventory/items/11/history', { error: 'Internal server error.', code: 500 }, 500]],
      console: [/^\[Inventory\] Verlauf konnte nicht geladen werden: ApiError: Internal server error\.$/],
      actions: [CAR],
    },
    'admin-mobile-detail': { role: 'admin', device: 'mobile', actions: [CAR] },
    // The page's own dialogs (plan E3).
    'admin-new': { role: 'admin', actions: ['.page-fab'] },
    'admin-edit': { role: 'admin', actions: ['#detail-pane-edit'] },
    'admin-complete': { role: 'admin', actions: [CAR, '.inventory-tracked-date-detail-row__done'] },
    'admin-locations': { role: 'admin', actions: ['.popover-menu__item[data-action="manage-locations"]'] },
    'admin-categories': { role: 'admin', actions: ['.popover-menu__item[data-action="manage-categories"]'] },
  },
};

/**
 * The id SQLite gave the row just inserted (the seed's `run()` is typed `unknown`).
 * @param {unknown} result
 */
const rowId = (result) => Number(/** @type {{ lastInsertRowid: number | bigint }} */ (result).lastInsertRowid);

/** A 1x1 PNG: the row and the detail draw a photo instead of the category icon. */
const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/**
 * Storage places, the items, their tracked dates and the car's service log.
 *
 * Nobody else reads these rows: the overview has no inventory block, the search
 * reads item names only for the `goldkiwi` token (none here), reminders and
 * notifications read an item or a tracked date only through a `reminders` row
 * (none here), the documents count only `inventory_item_documents` and the budget
 * only `inventory_item_entries` (none here). No GET route of the page writes
 * (measured: items, locations, categories, history only read). Dates are fixed
 * around FROZEN_NOW (2026-03-11), stamps too, not SQLite's clock.
 * @param {import('../page-golden-pages.js').SeedOptions} options
 */
export function seed({ db, ids }) {
  const { admin, member } = ids;
  const STAMP = '2026-01-05T08:00:00Z';

  const place = db.prepare(`
    INSERT INTO inventory_locations (name, parent_id, icon, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, '${STAMP}', '${STAMP}')
  `);
  const flat = rowId(place.run('golden.loc.flat', null, 'home', 0));
  const study = rowId(place.run('golden.loc.study', flat, 'package', 0));
  const garage = rowId(place.run('golden.loc.garage', null, 'car', 1));

  const insert = db.prepare(`
    INSERT INTO inventory_items
      (name, brand, model, serial_number, category, location_id, purchase_date, purchase_price, currency,
       vendor, warranty_months, condition, status, notes, created_by, photo_data, account_username,
       odometer, odometer_unit, odometer_on, created_at, updated_at)
    VALUES (@name, @brand, @model, @serial, @category, @location, @purchased, @price, @currency,
      @vendor, @warranty, @condition, @status, @notes, @by, @photo, @username,
      @odometer, @unit, @odometerOn, '${STAMP}', '${STAMP}')
  `);
  /** @param {Record<string, unknown>} fields the columns that differ from the defaults below */
  const item = (fields) => rowId(insert.run({
    brand: null, model: null, serial: null, category: 'other', location: null, purchased: null, price: null,
    currency: null, vendor: null, warranty: null, condition: 'good', status: 'active', notes: null, by: admin,
    photo: null, username: null, odometer: null, unit: null, odometerOn: null, ...fields,
  }));

  // 10: everything the detail and the edit form show; warranty ends 2026-04-01.
  const laptop = item({
    name: 'golden.inv.laptop', brand: 'golden.brand', model: 'golden.model', serial: 'SN-0001',
    category: 'electronics', location: study, purchased: '2024-04-01', price: 1299, currency: 'EUR',
    vendor: 'golden.vendor', warranty: 24, condition: 'new', notes: 'golden.inv.laptop.notes',
    photo: PHOTO, username: 'golden.inv.user',
  });
  // 11: the car, its odometer and service log (the chart).
  const car = item({
    name: 'golden.inv.car', brand: 'golden.car.brand', category: 'vehicles', location: garage,
    purchased: '2022-05-20', price: 18500, currency: 'EUR', odometer: 53120, unit: 'km', odometerOn: '2026-02-20',
  });
  // 12: the member's own bike, an overdue date.
  const bike = item({ name: 'golden.inv.bike', category: 'sports', location: garage, price: 899, currency: 'EUR', by: member });
  // 13: in a foreign currency (not in the sum), worn.
  item({ name: 'golden.inv.drill', category: 'household', location: flat, price: 89.9, currency: 'USD', condition: 'poor' });
  // 14: sold.
  item({ name: 'golden.inv.lamp', category: 'household', price: 49, currency: 'EUR', status: 'sold' });

  const date = db.prepare(`
    INSERT INTO inventory_item_dates
      (item_id, label, date, reminder_offset_days, interval_months, interval_distance, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, '${STAMP}', '${STAMP}')
  `);
  date.run(laptop, 'golden.date.battery', '2026-09-01', 30, null, null, admin);
  const service = rowId(date.run(car, 'golden.date.service', '2026-03-25', 14, 12, 15000, admin));
  date.run(bike, 'golden.date.check', '2026-03-01', 7, null, null, member);

  const log = db.prepare(`
    INSERT INTO inventory_item_service_log
      (item_id, item_date_id, label, performed_on, odometer, vendor, note, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '${STAMP}', '${STAMP}')
  `);
  log.run(car, service, 'golden.log.service', '2025-03-10', 42000, 'golden.garage', null, admin);
  log.run(car, null, 'golden.log.tyres', '2025-09-15', 48500, null, 'golden.log.note', admin);
  log.run(car, service, 'golden.log.service', '2026-02-20', 53120, 'golden.garage', null, admin);
}
