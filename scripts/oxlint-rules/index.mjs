/**
 * Module: the pattern rules written as code
 * Purpose: Most pattern rules of the `yv` plugin are selectors for ESLint's no-restricted-syntax
 *          (scripts/generate-oxlint-overrides.mjs). A few need more than one node: a whole SQL
 *          string, the function around a statement, the ancestors of a text, or the call graph of
 *          the server. They are ESLint rules (`create(context)`) of their own, one export per rule
 *          name of RULES (`code: true` there); scripts/oxlint-tags.mjs registers them under the
 *          same plugin. Every message starts with the rule's tag, so the baseline keys it like a
 *          selector (`oxlint/no-restricted-syntax/<TAG>`).
 *          oxlint 1.93 gives a JS plugin rule `context.sourceCode` (text, getAncestors, getScope),
 *          `context.filename` and `context.cwd` (measured 1 Dec 2026 on a probe plugin).
 */
import { floatingJob, getAwait, getLateWrite } from './after-response.mjs';
import { browserClock, zoneFormatter } from './browser-clock.mjs';
import { calUploadFlag } from './cal-upload-flag.mjs';
import { drawIcons } from './draw-icons.mjs';
import { enterIme } from './enter-key.mjs';
import { germanText } from './german-text.mjs';
import { litBinding, litContainer, litEsc, litUnsafe, litUrl } from './lit-template.mjs';
import { peopleList, peopleListActive } from './people-list.mjs';
import { sharedDom } from './shared-dom.mjs';
import { moneyNumber } from './money-number.mjs';
import { staggerHost } from './stagger-host.mjs';
import { taskStatus } from './task-status.mjs';
import { txAsyncFn, txAwaitInside } from './tx-body.mjs';

/** @type {Record<string, { create: (context: any) => Record<string, (node: any) => void> | {} }>} */
export const CODE_RULES = {
  'floating-job': floatingJob,
  'get-late-write': getLateWrite,
  'get-await': getAwait,
  'people-list': peopleList,
  'people-list-active': peopleListActive,
  'task-status': taskStatus,
  'german-text': germanText,
  'cal-upload-flag': calUploadFlag,
  'lit-unsafe': litUnsafe,
  'lit-url': litUrl,
  'lit-esc': litEsc,
  'lit-container': litContainer,
  'lit-binding': litBinding,
  'shared-dom': sharedDom,
  'draw-icons': drawIcons,
  'browser-clock': browserClock,
  'zone-formatter': zoneFormatter,
  'enter-ime': enterIme,
  'stagger-host': staggerHost,
  'money-number': moneyNumber,
  'tx-async-fn': txAsyncFn,
  'tx-await-inside': txAwaitInside,
};
