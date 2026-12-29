/**
 * Module: reward notices (#1749)
 * Purpose: A request that waits for a decision (pocket-money withdrawal or
 *          deposit, reward redemption) tells the administrators; the decision
 *          tells the child. One mechanism for both kinds.
 *
 * Call AFTER the transaction has committed. Both functions return at once and
 * never throw: a notice must not delay or break the booking.
 *
 * THE TEXT NAMES THE PERSON AND THE KIND, NEVER AN AMOUNT, A NOTE OR THE NAME OF
 * THE REWARD: it can stand on a lock screen or a shared device, and a money
 * balance is for the child and the administrators only.
 *
 * Language: the household's, as for reminders - the server does not know the
 * language a person has chosen on their device.
 *
 * Dependencies: services/notifications.js (the send and its recipient check)
 */
import { createLogger } from '../logger.js';
import { actorForUser, authorize } from '../authorize/index.ts';
import { resolveHouseholdLocale, translate } from '../utils/i18n.js';
import { runExternalJob } from '../utils/restore-state.js';
import { householdMemberSql } from './household-members.js';
import { sendPersonalNotice } from './notifications.js';

const log = createLogger('RewardNotices');

/** @type {Record<string, string>} */
const KIND_KEY = { reward: 'Reward', withdrawal: 'Withdrawal', deposit: 'Deposit' };
/** @type {Record<string, string>} */
const OUTCOME_KEY = { fulfilled: 'Approved', rejected: 'Rejected' };

/*
 * WHAT THE CHILD WAS LAST TOLD ABOUT A REQUEST. A decision can be taken back
 * ("Undo", #R23) and taken again; the same outcome twice is no news. Kept in
 * memory only: the way back is open for a few minutes, and a restart in between
 * costs one repeated notice, not a wrong one.
 */
const told = new Map();

/**
 * @param {any} database
 * @param {any} row
 * @param {string} key
 * @param {string} tag
 */
function payloadFor(database, row, key, tag) {
  const locale = resolveHouseholdLocale(database);
  const name = database.prepare('SELECT display_name FROM users WHERE id = ?').get(row.user_id)?.display_name ?? '';
  return {
    title: translate(locale, 'nav.rewards'),
    body: translate(locale, key, { name }),
    url: '/rewards',
    tag,
    priority: 'default',
  };
}

/** @param {() => Promise<void>} run */
function later(run) {
  void runExternalJob(run).catch((err) => log.warn('Could not send a reward notice:', err?.message || err));
}

/**
 * To everybody who may decide: the household members who manage the household,
 * the same question PATCH /rewards/redemptions/{id} asks. Not to who filed it.
 *
 * @param {any} database
 * @param {any} row      the stored row of reward_redemptions
 * @param {number} actorId
 */
export function notifyRewardRequest(database, row, actorId) {
  later(async () => {
    if (row.status !== 'pending') return;
    const payload = payloadFor(database, row, `rewards.notify${KIND_KEY[row.kind]}Request`, `reward-request-${row.id}`);
    const deciders = database.prepare(`SELECT u.id FROM users u WHERE ${householdMemberSql('u')}`).all()
      .map((/** @type {{ id: number }} */ user) => user.id)
      .filter((/** @type {number} */ id) => id !== actorId
        && authorize(actorForUser(database, id), 'manage', { household: true }).allowed);
    await Promise.all(deciders.map((/** @type {number} */ id) => sendPersonalNotice(database, id, { module: 'rewards', payload })));
  });
}

/**
 * To the person the request is about, when it was approved or rejected.
 *
 * @param {any} database
 * @param {any} row      the stored row of reward_redemptions after the decision
 * @param {number} actorId
 */
export function notifyRewardDecision(database, row, actorId) {
  later(async () => {
    const outcome = OUTCOME_KEY[row.status];
    if (!outcome || row.user_id === actorId) return;
    const request = `${row.id}:${row.created_at}`;
    if (told.get(request) === outcome) return;
    told.set(request, outcome);
    const payload = payloadFor(database, row, `rewards.notify${KIND_KEY[row.kind]}${outcome}`, `reward-decision-${row.id}`);
    await sendPersonalNotice(database, row.user_id, { module: 'rewards', payload });
  });
}
