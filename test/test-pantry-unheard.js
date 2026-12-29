/**
 * Pantry: a step that falls is told, whoever saw the page then (#3722). An entry in storage belongs
 * to one step and leaves once the step is settled or the user has heard that it fell; what fell
 * unheard is told when the page is in view again, one message per batch, and cleared after it.
 * The real page behind its test door against the stub server of pantry-take-harness.js.
 * Run: npm run test:pantry-unheard
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  G, storage, OUTBOX, parked, P, BUTTER_ID, until, drain, gate, stubServer, takePanel, stage, cleanup, butter, take, quiet, documentListeners,
} from './pantry-take-harness.js';
import { leavePantry, fire, parkBehindUndo, PARKED_BEHIND_UNDO, nextLoad, sentBeforePagehide, DROPPED, UNCLEAR, sentOf } from './pantry-parked-harness.js';

const WQ = /** @type {any} */ (await import('../public/pages/pantry/write-queue.ts'));

const { pantryMod } = /** @type {any} */ (await import('../public/pages/pantry/state.ts'));

const msgs = (/** @type {any} */ page) => page.toasts.map((/** @type {any} */ toast) => toast.msg);
const STEP_DROPPED = 'pantry.stepDropped{"name":"Butter"}';
/** The entries of this page that fell and were not heard yet. */
const unheard = () => parked().filter((/** @type {any} */ e) => e.fell);

/** A step refused with `status` while the page was away; its message came up where nobody was. */
async function fellUnseen(status = 500) {
  const opened = await sentOnPagehideEvent();
  opened.server.refuse.patch = status;
  opened.transit.release();
  await until(() => unheard().length === 1, 'the step to fall unseen');
  await until(quiet(opened.server), 'the list to be read');
  await drain();
  opened.page.toasts.length = 0;
  return opened;
}

/** One step of 100 down from 250, sent by the pagehide itself and held in transit. */
async function sentOnPagehideEvent() {
  const page = stage(250);
  const server = stubServer(250);
  P.setUserForTest(4);
  const transit = gate();
  server.hold.patch = transit;
  P.setQuantityDebounceMsForTest(200);
  P.adjustQuantity(butter(), -1, page.row);
  fire('pagehide');
  await until(() => server.open === 1, 'the step to be sent');
  return { page, server, transit };
}

test('#3722: a resend given up drops the step tapped since: one message, and nothing stays unheard', async () => {
  try {
    const { page, server, first } = await sentBeforePagehide();
    server.hold.patch = gate();
    WQ.setWriteTimeoutMsForTest(200);
    fire('pagehide');
    server.cut.patch = true;
    first.release();
    await until(() => server.open === 1, 'the PATCH to break off unseen');
    await drain();
    page.toasts.length = 0;
    fire('pageshow');
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => page.toasts.length > 0, 'the resend to be given up');
    await drain();
    assert.equal(P.intents.size, 0, 'the second step fell');
    assert.deepEqual(msgs(page), [STEP_DROPPED]);
    assert.deepEqual(parked(), []);
    assert.deepEqual(server.log, ['patch 150'], 'the second step was not written');
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    fire('pageshow');
    cleanup();
  }
});

test('#3722: the next tap leaves the notice of a step nobody heard of, and it is told', async () => {
  try {
    const { page, server } = await fellUnseen();
    const read = gate();
    server.hold.get = read;
    fire('pageshow');
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.log.length === 1, 'the next step to be written');
    assert.equal(unheard().length, 1, 'the step before it stays unheard');
    read.release();
    await until(() => page.toasts.length > 0, 'it to be told');
    await drain();
    assert.deepEqual(msgs(page), [DROPPED]);
    assert.deepEqual(parked(), []);
    assert.deepEqual(server.log, ['patch 150']);
  } finally {
    fire('pageshow');
    cleanup();
  }
});

test('#3722: a step parked behind an undo whose answer is lost while the page is away: told once it is back', async () => {
  try {
    const { page, server, back } = await parkBehindUndo();
    fire('pagehide');
    server.lose.undo = true;
    back.release();
    await until(quiet(server), 'the undo to end');
    await drain();
    assert.deepEqual(unheard().map((/** @type {any} */ e) => e.notice), [true], 'a notice any older code tells as well');
    page.toasts.length = 0;
    fire('pageshow');
    await until(() => page.toasts.length > 0, 'it to be told');
    await drain();
    assert.deepEqual(msgs(page), [DROPPED]);
    assert.deepEqual(parked(), []);
    fire('pagehide');
    fire('pageshow');
    await drain();
    assert.equal(page.toasts.length, 1, 'not again the next time');
  } finally {
    fire('pageshow');
    cleanup();
  }
});

test('#3722: the undo and the take say in their own message that the step behind them fell', async () => {
  try {
    const { page, server, back } = await parkBehindUndo();
    page.toasts.length = 0;
    server.lose.undo = true;
    back.release();
    await until(() => page.toasts.length > 0, 'the undo to fail');
    await drain();
    assert.equal(page.toasts.length, 1);
    assert.match(page.toasts[0].msg, /pantry\.stepDropped/);
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
  try {
    const { page, server, first: transit } = await sentBeforePagehide();
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    P.openTakeModal(butter());
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    transit.release();
    const answer = gate();
    server.holdAnswer.take = answer;
    server.lose.take = true;
    await until(() => server.log.length === 2, 'the take to be booked');
    P.adjustQuantity(butter(), -1, page.row);
    answer.release();
    await until(() => page.toasts.length > 0, 'the take to fail');
    await drain();
    assert.equal(page.toasts.length, 1);
    assert.match(page.toasts[0].msg, /pantry\.stepDropped/);
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3722: a step whose answer was lost but that landed is not told on the way back', async () => {
  try {
    const { page, server, transit } = await sentOnPagehideEvent();
    server.lose.patch = true;
    transit.release();
    await until(() => server.reads.length >= 1 && quiet(server)(), 'the list to be read');
    await drain();
    page.toasts.length = 0;
    fire('pageshow');
    await until(() => parked().length === 0, 'it to be settled');
    await drain();
    assert.equal(butter().quantity, 150);
    assert.deepEqual(page.toasts, []);
  } finally {
    fire('pageshow');
    cleanup();
  }
});

test('#3722: two steps of one batch that fell unheard make one message', async () => {
  try {
    const { page, server } = await fellUnseen();
    server.offline = true; // back, but the list cannot be read: still unheard
    fire('pageshow');
    await drain();
    server.offline = false;
    const second = gate();
    server.hold.patch = second;
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    fire('pagehide');
    await until(() => server.open === 1, 'the second step to be sent');
    server.refuse.patch = 409;
    second.release();
    await until(() => unheard().length === 2, 'it to fall unseen as well');
    await until(quiet(server), 'the list to be read');
    await drain();
    page.toasts.length = 0;
    fire('pageshow');
    await until(() => page.toasts.length > 0, 'them to be told');
    await drain();
    assert.deepEqual(msgs(page), [DROPPED]);
    assert.deepEqual(parked(), []);
  } finally {
    fire('pageshow');
    cleanup();
  }
});

test('#3722: another tab decides the step while this page reads the list on its way back: told there, not here', async () => {
  try {
    const { page, server } = await fellUnseen();
    const read = gate();
    server.hold.get = read;
    fire('pageshow');
    await until(() => server.reads.length > 0, 'the list to be asked for');
    storage.delete(OUTBOX);
    read.release();
    await drain();
    await drain();
    assert.deepEqual(page.toasts, []);
  } finally {
    fire('pageshow');
    cleanup();
  }
});

test('#3722: a step that fell does not keep another parked step from being written, where its version is known', async () => {
  const fell = { batch: BUTTER_ID, notice: true, fell: true, sent: 150, sentVersion: 1, step: 1, at: 1_000_000, user: 4, page: 'tab-1' };
  for (const [over, log] of /** @type {Array<[object, string[]]>} */ ([[{}, ['patch 150 keepalive']], [{ baseVersion: undefined }, []]])) {
    try {
      const { page, server } = await nextLoad(250);
      storage.set(OUTBOX, JSON.stringify([fell, { ...PARKED_BEHIND_UNDO, at: 1_000_000, page: 'tab-2', step: 9, ...over }]));
      P.replayParkedSteps(1_000_000 + 60_000);
      await until(quiet(server), 'the replay to settle');
      await drain();
      assert.deepEqual(server.log, log);
      assert.deepEqual(msgs(page), [UNCLEAR], 'the one that fell is told in any case, once - it was sent, so its outcome is unclear (#3706)');
      assert.deepEqual(parked(), []);
    } finally {
      cleanup();
    }
  }
});

test('#3722: the pantry was left when the step failed: the next visit tells it', async () => {
  try {
    const { page, server, first } = await sentBeforePagehide();
    const comeBack = leavePantry(page);
    server.refuse.patch = 500;
    first.release();
    await until(() => unheard().length === 1, 'the step to fall unseen');
    await until(quiet(server), 'the list to be read');
    await drain();
    assert.deepEqual(page.toasts, []);
    comeBack();
    P.replayParkedSteps();
    await drain();
    assert.deepEqual(msgs(page), [DROPPED]);
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3722: the entry goes after the message is up, not before', async () => {
  /** @type {number[]} */
  const stood = [];
  const count = () => {
    const show = G.window.yuvomi.showToast;
    G.window.yuvomi.showToast = (/** @type {any[]} */ ...args) => { stood.push(parked().length); return show(...args); };
  };
  try {
    const { server, first } = await sentBeforePagehide();
    count();
    server.refuse.patch = 500;
    first.release();
    await until(() => stood.length === 1, 'the failure to be told');
    cleanup();
    await nextLoad(300);
    count();
    P.replayParkedSteps(1_000_000 + 60_000);
    assert.deepEqual(stood, [1, 1]);
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3722: a replay on its way as the page closes leaves a notice, and one refused unseen is told on the way back', async () => {
  for (const status of [200, 409]) {
    try {
      const { page, server } = await nextLoad(250);
      const transit = gate();
      server.hold.patch = transit;
      P.replayParkedSteps(1_000_000 + 60_000);
      await until(() => server.open === 1, 'the replay to be sent');
      assert.deepEqual(parked(), []);
      fire('pagehide');
      assert.deepEqual(sentOf(), [[150, 3]]);
      assert.equal(parked()[0].fell, true, 'never sent again: it keeps no other parked step from being written');
      if (status !== 200) server.refuse.patch = status;
      transit.release();
      await until(quiet(server), 'the replay to settle');
      await drain();
      assert.equal(parked().length, status === 200 ? 0 : 1);
      page.toasts.length = 0;
      fire('pageshow');
      await drain();
      await drain();
      assert.deepEqual(msgs(page), status === 200 ? [] : [DROPPED]);
      assert.deepEqual(parked(), []);
    } finally {
      fire('pageshow');
      cleanup();
    }
  }
});

test('#3722: a pantry loaded out of view decides the parked steps once it is in view', async () => {
  try {
    const { page, server } = await nextLoad(300);
    fire('pagehide');
    P.replayParkedSteps(1_000_000 + 60_000);
    await drain();
    assert.equal(parked().length, 1);
    assert.deepEqual(page.toasts, []);
    fire('pageshow');
    await until(() => page.toasts.length > 0, 'it to be told');
    assert.deepEqual(msgs(page), [DROPPED]);
    assert.deepEqual(parked(), []);
    assert.deepEqual(server.log, []);
  } finally {
    fire('pageshow');
    cleanup();
  }
});

test('#3722: the PATCH is refused beside its resend: the step tapped since falls, and is told', async () => {
  try {
    const { page, server, first } = await sentBeforePagehide();
    fire('pagehide');
    await until(() => server.log.length === 1, 'the resend to land');
    fire('pageshow');
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    server.refuse.patch = 403;
    first.release();
    await until(() => page.toasts.length > 0, 'the second step to be told');
    await drain();
    assert.equal(P.intents.size, 0, 'the second step fell');
    assert.deepEqual(msgs(page), [STEP_DROPPED]);
    assert.deepEqual(parked(), []);
    assert.deepEqual(server.log, ['patch 150 keepalive']);
  } finally {
    fire('pageshow');
    cleanup();
  }
});

test('#3722: the PATCH is refused beside its resend: the step tapped since falls behind a search, and is told', async () => {
  try {
    const { page, server, first } = await sentBeforePagehide();
    fire('pagehide');
    await until(() => server.log.length === 1, 'the resend to land');
    fire('pageshow');
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    page.row.isConnected = false; // taken away by a search
    server.refuse.patch = 403;
    first.release();
    await until(() => page.toasts.length > 0, 'the second step to be told');
    await drain();
    assert.equal(P.intents.size, 0, 'the second step fell');
    assert.deepEqual(msgs(page), [DROPPED]);
    assert.deepEqual(parked(), []);
    assert.deepEqual(server.log, ['patch 150 keepalive']);
  } finally {
    fire('pageshow');
    cleanup();
  }
});

test('#3722: the receipt of a take sent again says that the step behind it fell', async () => {
  try {
    const page = stage(250);
    const server = stubServer(250);
    P.setUserForTest(4);
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    P.openTakeModal(butter());
    page.opened.at(-1).onSave(panel);
    server.lose.take = true;
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1, 'the take to stay open');
    await until(quiet(server), 'the list to be read');
    await drain();
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 2, 'the receipt');
    assert.deepEqual(server.log, ['take -30 -> 220', 'take replayed']);
    assert.equal(P.intents.size, 0, 'the step fell');
    assert.match(page.toasts[1].msg, /pantry\.stepDropped/);
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3722: a tab opened behind another one gets its pageshow while it is hidden: told once it is in front', async () => {
  try {
    const { page } = await fellUnseen();
    G.document.visibilityState = 'hidden';
    fire('pageshow');
    await drain();
    assert.deepEqual(page.toasts, []);
    delete G.document.visibilityState;
    for (const fn of documentListeners.visibilitychange) fn({});
    await until(() => page.toasts.length > 0, 'it to be told');
    assert.deepEqual(msgs(page), [DROPPED]);
    assert.deepEqual(parked(), []);
  } finally {
    delete G.document.visibilityState;
    fire('pageshow');
    cleanup();
  }
});

test('#3722: back in view without a network: told once the network is back', async () => {
  try {
    const { page, server } = await fellUnseen(403);
    server.offline = true;
    fire('pageshow');
    await drain();
    assert.deepEqual(page.toasts, [], 'the list could not be read');
    server.offline = false;
    fire('online');
    await until(() => page.toasts.length > 0, 'it to be told');
    assert.deepEqual(msgs(page), [DROPPED]);
    assert.deepEqual(parked(), []);
  } finally {
    fire('pageshow');
    cleanup();
  }
});

test('#3722: a search took the row away, the pantry is still in view: the failure is told now', async () => {
  for (const status of [500, 409]) {
    try {
      const { page, server, first } = await sentBeforePagehide();
      page.row.isConnected = false;
      server.refuse.patch = status;
      first.release();
      await until(() => page.toasts.length > 0, 'it to be told');
      await drain();
      assert.deepEqual(msgs(page), [DROPPED]);
      assert.deepEqual(parked(), []);
    } finally {
      cleanup();
    }
  }
});

test('#3722: the session ended while the step was on its way: nothing is parked for it afterwards', async () => {
  const { forgetParkedSteps } = await import('../public/utils/pantry-outbox.ts');
  try {
    const { server, transit } = await sentOnPagehideEvent();
    assert.equal(parked().length, 1);
    // What api.js does on the 401, before it throws.
    forgetParkedSteps();
    server.refuse.patch = 401;
    transit.release();
    await until(quiet(server), 'the step to fail');
    await drain();
    assert.deepEqual(parked(), []);
  } finally {
    fire('pageshow');
    cleanup();
  }
});

test('#3722: a search took the row away, another device changed the batch: the replaced step and the newer one are told now, once', async () => {
  try {
    const { page, server, first } = await sentBeforePagehide();
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    page.row.isConnected = false;
    server.quantity = 80;
    server.version = 5;
    first.release();
    await until(() => page.toasts.length > 0, 'it to be told');
    await drain();
    assert.equal(P.intents.size, 0, 'the newer step fell as well');
    assert.deepEqual(msgs(page), [DROPPED]);
    assert.deepEqual(parked(), []);
    assert.equal(server.quantity, 80);
  } finally {
    cleanup();
  }
});

test('#3722: the session ended while a replay was on its way and the rate limit refused it: it is not parked again', async () => {
  const { forgetParkedSteps } = await import('../public/utils/pantry-outbox.ts');
  try {
    const { server } = await nextLoad(250);
    const transit = gate();
    server.hold.patch = transit;
    P.replayParkedSteps(1_000_000 + 60_000);
    await until(() => server.open === 1, 'the replay to be sent');
    forgetParkedSteps();
    server.refuse.patch = 429;
    transit.release();
    await until(quiet(server), 'the replay to settle');
    await drain();
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

/** Opens the take dialog for `amount`; the function returned sends it, each time with the dialog's key. */
function takeDialog(/** @type {any} */ page, /** @type {string} */ amount) {
  const { panel, on } = takePanel({ '#pantry-take-amount': amount });
  P.openTakeModal(butter());
  page.opened.at(-1).onSave(panel);
  return () => on['#pantry-take-form submit']({ preventDefault() {} });
}

/** The messages but the receipts of the take and the undo. */
const told = (/** @type {any} */ page) => msgs(page).filter((/** @type {string} */ m) => /StepDropped/.test(m));

for (const [name, opts] of /** @type {Array<[string, { lose?: boolean, unknown?: boolean }]>} */ ([
  ['while the list is read', {}],
  ['and its receipt is lost', { lose: true }],
  ['on a stock nobody knows', { unknown: true }],
  ['on a stock nobody knows, and its receipt is lost', { unknown: true, lose: true }],
])) {
  test(`#3722: a take leaves just the amount of a step that was refused, ${name}: the step is still told`, async () => {
    try {
      const { page, server, transit } = await sentOnPagehideEvent();
      server.refuse.patch = 500;
      server.offline = opts.unknown === true;
      transit.release();
      await until(() => unheard().length === 1, 'the step to fall unseen');
      await until(quiet(server), 'the list to be read');
      await drain();
      page.toasts.length = 0;
      const read = gate();
      if (!opts.unknown) server.hold.get = read;
      fire('pageshow');
      await drain();
      server.offline = false;
      server.lose.take = opts.lose === true;
      takeDialog(page, '100')();
      await until(() => page.toasts.length > 0, 'the take to answer');
      assert.equal(server.quantity, 150, 'the amount the step had sent');
      assert.equal(server.version, 2, 'one version on, too');
      read.release();
      fire('online');
      await until(() => told(page).length > 0, 'the step to be told');
      await drain();
      assert.deepEqual(told(page), [DROPPED]);
      assert.deepEqual(parked(), []);
    } finally {
      fire('pageshow');
      cleanup();
    }
  });
}

test('#3722: an undo leaves just the amount of a step that was refused: the step is still told', async () => {
  try {
    const page = stage(250);
    const server = stubServer(250);
    P.setUserForTest(4);
    const undo = await take(page, '100');
    const transit = gate();
    server.hold.patch = transit;
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), 1, page.row);
    fire('pagehide');
    await until(() => server.open === 1, 'the step to be sent');
    assert.deepEqual(sentOf(), [[250, 2]]);
    server.refuse.patch = 500;
    transit.release();
    await until(() => unheard().length === 1, 'the step to fall unseen');
    await until(quiet(server), 'the list to be read');
    await drain();
    page.toasts.length = 0;
    const read = gate();
    server.hold.get = read;
    fire('pageshow');
    await undo();
    assert.deepEqual([server.quantity, server.version], [250, 3]);
    read.release();
    await until(() => told(page).length > 0, 'the step to be told');
    await drain();
    assert.deepEqual(told(page), [DROPPED]);
    assert.deepEqual(parked(), []);
  } finally {
    fire('pageshow');
    cleanup();
  }
});

test('#3722: a take sent again is booked only now, and leaves the amount of a step refused in between: told', async () => {
  try {
    const page = stage(250);
    const server = stubServer(250);
    P.setUserForTest(4);
    const send = takeDialog(page, '100');
    server.refuse.take = 500;
    send();
    await until(() => page.toasts.length === 1, 'the take to stay open');
    await until(quiet(server), 'the list to be read');
    await drain();
    const transit = gate();
    server.hold.patch = transit;
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    fire('pagehide');
    await until(() => server.open === 1, 'the step to be sent');
    server.refuse.patch = 500;
    server.offline = true;
    transit.release();
    await until(() => unheard().length === 1, 'the step to fall unseen');
    await drain();
    fire('pageshow');
    await drain();
    page.toasts.length = 0;
    server.offline = false;
    send();
    await until(() => page.toasts.length > 0, 'the take to answer');
    fire('online');
    await until(() => told(page).length > 0, 'the step to be told');
    await drain();
    assert.deepEqual([server.quantity, server.version], [150, 2]);
    assert.deepEqual(told(page), [DROPPED]);
    assert.deepEqual(parked(), []);
  } finally {
    fire('pageshow');
    cleanup();
  }
});

for (const [unknown, lose] of [[false, false], [true, false], [false, true]]) {
  test(`#3722: a step that landed is not told after a take, the stock ${unknown ? 'unknown' : 'read'} before it${lose ? ', the receipt lost' : ''}`, async () => {
    try {
      const { page, server, transit } = await sentOnPagehideEvent();
      server.lose.patch = true;
      server.offline = unknown;
      transit.release();
      await until(() => (unknown ? unheard().length === 1 : server.reads.length >= 1) && quiet(server)(), 'the step to settle or fall unseen');
      await drain();
      page.toasts.length = 0;
      const read = gate();
      if (!unknown) server.hold.get = read;
      fire('pageshow');
      await drain();
      server.offline = false;
      server.lose.take = lose;
      takeDialog(page, '30')();
      await until(() => server.quantity === 120, 'the take to be booked');
      read.release();
      fire('online');
      await until(() => parked().length === 0, 'the notice to go');
      await drain();
      assert.deepEqual(told(page), []);
    } finally {
      fire('pageshow');
      cleanup();
    }
  });
}

test('#3722: another device brought the stock to the amount of a refused step: the receipt of a take tells them apart by the version', async () => {
  try {
    const { page, server, transit } = await sentOnPagehideEvent();
    server.refuse.patch = 500;
    server.offline = true;
    transit.release();
    await until(() => unheard().length === 1, 'the step to fall unseen');
    await until(quiet(server), 'the list to be asked for');
    await drain();
    page.toasts.length = 0;
    fire('pageshow');
    await drain();
    server.offline = false;
    server.quantity = 150;
    server.version = 5;
    takeDialog(page, '30')();
    await until(() => page.toasts.length > 0, 'the take to answer');
    fire('online');
    await until(() => told(page).length > 0, 'the step to be told');
    await drain();
    assert.deepEqual(told(page), [DROPPED]);
    assert.deepEqual(parked(), []);
  } finally {
    fire('pageshow');
    cleanup();
  }
});

test('#3729: a refused step decided by the confirmed read is still told after an external write leaves the same amount and version', async () => {
  for (const kind of /** @type {Array<'500' | '409'>} */ (['500', '409'])) {
    try {
      const page = stage(250);
      const server = stubServer(250);
      P.setUserForTest(4);
      const hold = gate();
      if (kind === '500') {
        server.hold.patch = hold;
        server.refuse.patch = 500;
      } else {
        const origPatch = G.__apiStub.patch;
        G.__apiStub.patch = async () => {
          server.open += 1;
          await hold.promise;
          server.open -= 1;
          G.__apiStub.patch = origPatch;
          throw Object.assign(new Error('changed'), {
            status: 409,
            data: { error: 'changed', code: 409, reason: 'pantry_item_changed', data: { id: BUTTER_ID, quantity: 260, version: 2 } },
          });
        };
      }
      P.setQuantityDebounceMsForTest(200);
      P.adjustQuantity(butter(), -1, page.row);
      fire('pagehide');
      await until(() => server.open === 1, `${kind}: the step to be sent`);
      hold.release();
      await until(() => unheard().length === 1 && server.reads.length >= 1 && quiet(server)(), `${kind}: the list to be read`);
      await drain();
      page.toasts.length = 0;
      // Outside the pantry write queue: a recipe take, shopping transfer, or edit PUT leaves (150, v2).
      server.quantity = 150;
      server.version = 2;
      fire('pageshow');
      await until(() => told(page).length > 0, `${kind}: the refused step to be told`);
      await drain();
      assert.deepEqual(told(page), [DROPPED], kind);
      assert.deepEqual(parked(), [], kind);
    } finally {
      fire('pageshow');
      cleanup();
    }
  }
});

test('#3729: a landed step with a lost answer decided by the confirmed read is not told after an external write moves the stock', async () => {
  try {
    const { page, server, transit } = await sentOnPagehideEvent();
    server.lose.patch = true;
    transit.release();
    await until(() => server.reads.length >= 1 && quiet(server)(), 'the list to be read');
    await drain();
    page.toasts.length = 0;
    // Outside the pantry write queue: a recipe takes 30 after the step landed.
    server.quantity = 120;
    server.version = 3;
    fire('pageshow');
    await until(() => server.reads.length >= 1 && quiet(server)(), 'pageshow read to finish');
    await drain();
    assert.deepEqual(told(page), []);
    assert.deepEqual(parked(), []);
  } finally {
    fire('pageshow');
    cleanup();
  }
});

test('#3729: a read from before a resend lands does not strip the fallen notice when the resend lands without a readable receipt', async () => {
  for (const mode of /** @type {Array<'cut' | 'lose'>} */ (['cut', 'lose'])) {
    try {
      const { page, server, first } = await sentBeforePagehide();
      const resend = gate();
      server.hold.patch = resend;
      fire('pagehide');
      await drain();
      // Original PATCH fails while the resend is still in flight.
      const preResendRead = gate();
      server.hold.get = preResendRead;
      server.refuse.patch = 500;
      first.release();
      await until(() => server.reads.length === 1, 'the pre-resend read to start');
      // Pre-resend read sees (250, v1) before the resend reaches the server.
      preResendRead.release();
      await drain();
      // Now the resend lands (150, v2), but its answer is cut or unreadable.
      server[mode].patch = true;
      resend.release();
      await until(() => server.quantity === 150 && quiet(server)(), `${mode}: the resend to land and the follow-up read to settle`);
      await drain();
      page.toasts.length = 0;
      fire('pageshow');
      await drain();
      assert.deepEqual(told(page), [], `${mode}: the landed resend is not falsely told as dropped`);
      assert.deepEqual(parked(), [], `${mode}`);
    } finally {
      fire('pageshow');
      cleanup();
    }
  }
});

test('#3729: when a resend fails without landing, the notice is decided after it ends and survives a later matching external write', async () => {
  try {
    const { page, server, first } = await sentBeforePagehide();
    const resend = gate();
    server.hold.patch = resend;
    fire('pagehide');
    await drain();
    const preResendRead = gate();
    server.hold.get = preResendRead;
    server.refuse.patch = 500;
    first.release();
    await until(() => server.reads.length === 1, 'the pre-resend read to start');
    preResendRead.release();
    await drain();
    server.refuse.patch = 500;
    resend.release();
    await until(() => server.reads.length >= 2 && quiet(server)(), 'the post-resend read to finish');
    await drain();
    // Outside the pantry write queue: a recipe takes 100 leaving (150, v2).
    server.quantity = 150;
    server.version = 2;
    page.toasts.length = 0;
    fire('pageshow');
    await until(() => told(page).length > 0, 'the refused step to be told');
    await drain();
    assert.deepEqual(told(page), [DROPPED]);
    assert.deepEqual(parked(), []);
  } finally {
    fire('pageshow');
    cleanup();
  }
});

test('#3812: once the PATCH has its receipt, the end of its resend leaves a newer tap alone', async () => {
  // An HTTP 500, a lost connection, and an answer whose body broke off.
  for (const end of /** @type {(number | null)[]} */ ([500, 0, null])) {
    try {
      const { page, server, first } = await sentBeforePagehide();
      const resend = gate();
      const patch = G.__apiStub.patch;
      G.__apiStub.patch = async () => {
        G.__apiStub.patch = patch;
        await resend.promise;
        if (end === null) return null;
        throw Object.assign(new Error('no receipt'), { status: end, data: {} });
      };
      fire('pagehide');
      await drain();
      first.release();
      await until(() => server.quantity === 150 && parked().length === 0, `${end}: the receipt to be read`);
      fire('pageshow');
      P.adjustQuantity(butter(), -1, page.row);
      await drain();
      assert.equal(P.intents.size, 1, `${end}: the second step waits behind the resend`);
      page.toasts.length = 0;
      resend.release();
      await until(() => P.intents.size === 0, `${end}: the second step to settle`);
      await drain();
      assert.deepEqual(server.log, ['patch 150', 'patch 50'], String(end));
      assert.deepEqual(msgs(page), [], String(end));
      assert.deepEqual(parked(), [], String(end));
    } finally {
      fire('pageshow');
      cleanup();
    }
  }
});

/**
 * The pantry is left for another page while a step is held in transit; the step is given up there,
 * and the read after it shows the old stock. `back` is the next visit.
 */
async function givenUpUnseen(/** @type {number} */ lateMs) {
  pantryMod.LATE_LANDING_MS_OVERRIDE = lateMs;
  WQ.setWriteTimeoutMsForTest(30);
  const { page, server, first } = await sentBeforePagehide();
  const comeBack = leavePantry(page);
  await until(() => unheard().length === 1 && server.reads.length >= 1 && server.open === 1, 'the step to be given up unseen');
  await drain();
  assert.equal(server.quantity, 250);
  assert.deepEqual(msgs(page), []);
  const back = async () => {
    comeBack();
    await P.loadPantry();
    P.replayParkedSteps();
    await drain();
  };
  return { page, server, first, back };
}
const lateEnd = () => {
  WQ.setWriteTimeoutMsForTest(null);
  cleanup();
  pantryMod.LATE_LANDING_MS_OVERRIDE = null;
};

test('#3812: a step booked only after the read that followed its timeout is not told as dropped', async () => {
  try {
    const { page, server, first, back } = await givenUpUnseen(1000);
    first.release();
    await until(() => server.quantity === 150, 'the step to land late');
    await back();
    assert.deepEqual(msgs(page), []);
    assert.deepEqual(parked(), []);
  } finally { lateEnd(); }
});

test('#3812: a late landing is looked for once more, then a take of the same amount does not pass for the step', async () => {
  for (const offline of [false, true]) {
    try {
      const { page, server, back } = await givenUpUnseen(40);
      assert.deepEqual(sentOf(), [[150, 1]], 'the first read decides nothing for good');
      server.offline = offline;
      await until(() => parked()[0]?.sent === undefined, `offline ${offline}: the second look`);
      await drain();
      server.offline = false;
      // A recipe takes 100 outside the pantry.
      server.quantity = 150;
      server.version = 2;
      await back();
      assert.deepEqual(msgs(page), [DROPPED]);
      assert.deepEqual(parked(), []);
    } finally { lateEnd(); }
  }
});

test('#3812: a take of this page decides a step given up before it, also while that may still land', async () => {
  try {
    const { page, server, back } = await givenUpUnseen(1000);
    takeDialog(page, '100')();
    await until(() => server.quantity === 150, 'the take to be booked');
    await drain();
    page.toasts.length = 0;
    await back();
    assert.deepEqual(told(page), [DROPPED]);
    assert.deepEqual(parked(), []);
  } finally { lateEnd(); }
});

test('#3812: a step the server clearly refused keeps no amount a later booking could match', async () => {
  for (const status of [400, 403, 429]) {
    try {
      const { page, server, transit } = await sentOnPagehideEvent();
      assert.deepEqual(sentOf(), [[150, 1]]);
      server.refuse.patch = status;
      transit.release();
      await until(() => unheard().length === 1, `${status}: the step to fall unseen`);
      await drain();
      page.toasts.length = 0;
      // A recipe takes just that amount.
      server.quantity = 150;
      server.version = 2;
      fire('pageshow');
      await until(() => parked().length === 0, `${status}: the notice to be decided`);
      await drain();
      assert.deepEqual(told(page), [DROPPED], String(status));
    } finally {
      fire('pageshow');
      cleanup();
    }
  }
});
