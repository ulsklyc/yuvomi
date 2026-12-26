/**
 * Module: Settings - messages for module install and delete
 * Purpose: The server names every error with a stable `reason`
 *          (server/services/module-install.js, REASON_STATUS). Here it becomes
 *          a sentence in the UI language - one place for both sheets that show
 *          it: "Add own module" and the delete toast in "Active modules".
 * Dependencies: /i18n.js, /utils/friendly-error.ts.
 */

import { formatTime, t } from '/i18n.js';
import { errorSentence } from '/utils/friendly-error.ts';

type ApiError = {
  status?: number;
  message?: string;
  data?: { reason?: string; error?: string; resetAt?: string };
};

/**
 * Stable server `reason` codes -> message in the UI language. Literal keys,
 * so that test:i18n sees each one.
 */
const REASON_KEYS: Record<string, string> = Object.freeze({
  bad_url: 'settings.installModuleErrorBadUrl',
  repo_not_found: 'settings.installModuleErrorRepoNotFound',
  ref_not_found: 'settings.installModuleErrorRefNotFound',
  rate_limited: 'settings.installModuleErrorRateLimited',
  install_rate_limited: 'settings.installModuleErrorTooManyAttempts',
  github_failed: 'settings.installModuleErrorGithubFailed',
  not_zip: 'settings.installModuleErrorNotZip',
  too_large: 'settings.installModuleErrorTooLarge',
  too_many_entries: 'settings.installModuleErrorTooManyEntries',
  bomb: 'settings.installModuleErrorBomb',
  unsafe_path: 'settings.installModuleErrorUnsafePath',
  symlink: 'settings.installModuleErrorSymlink',
  encrypted: 'settings.installModuleErrorEncrypted',
  zip64: 'settings.installModuleErrorZip64',
  method: 'settings.installModuleErrorMethod',
  crc: 'settings.installModuleErrorCrc',
  duplicate: 'settings.installModuleErrorDuplicate',
  corrupt: 'settings.installModuleErrorCorrupt',
  unsupported_encoding: 'settings.installModuleErrorUnsupportedEncoding',
  no_manifest: 'settings.installModuleErrorNoManifest',
  path_not_found: 'settings.installModuleErrorPathNotFound',
  exists: 'settings.installModuleErrorExists',
  busy: 'settings.installModuleErrorBusy',
  not_writable: 'settings.installModuleErrorNotWritable',
  not_a_module: 'settings.installModuleErrorNotAModule',
  // The two 403s of these routes: test:api runs them as reasons that this
  // file reads (REASONS_READ_BY_A_PAGE), and searches for them here in quotes.
  // `module_web_install_disabled`: the operator has not set MODULES_ALLOW_WEB_INSTALL -
  // the sheet then shows no buttons at all (installPageStatus); the sentence
  // catches a page that was loaded before the switch.
  'module_session_required':'settings.installModuleErrorSessionRequired',
  'module_web_install_disabled':'settings.installModuleErrorWebInstallDisabled',
  // `not_web_installed` has come from BOTH install routes since review round 4:
  // modules/<id> is already there, but carries no install record (copied by
  // hand, perhaps a checkout with unfinished work) - the server does not replace
  // it (409, without `existing`), and the sheet shows this sentence instead of
  // the replace prompt. The sentence here says what to do in order to install
  // after all; for the delete toast see DELETE_REASON_KEYS.
  not_web_installed: 'settings.installModuleErrorNotWebInstalled',
  // Only on delete (modules-active.ts, deleteErrorText). The page does not offer
  // `bad_id` and `not_web_installed` in the first place (isDeletableModule); should
  // they arrive anyway, e.g. from an older open page, they must be readable.
  not_found: 'settings.moduleDeleteErrorNotFound',
  bad_id: 'settings.moduleDeleteErrorBadId',
});

/**
 * The same reasons when deleting, with one exception: `not_web_installed` there
 * means "remove the folder on the server", not "... and then install again".
 * Literal key for the same reason as above.
 */
const DELETE_REASON_KEYS: Record<string, string> = Object.freeze({
  ...REASON_KEYS,
  not_web_installed: 'settings.moduleDeleteErrorNotWebInstalled',
});

function errorText(error: ApiError, keys: Record<string, string>): string {
  const reason = error?.data?.reason as string;
  const serverText = typeof error?.data?.error === 'string' ? error.data.error : '';
  if (reason === 'bad_manifest') {
    return serverText
      ? t('settings.installModuleErrorBadManifest', { detail: serverText })
      : t('settings.installModuleErrorGeneric');
  }
  // GitHub's limit names when it resets - as the viewer's local time that is more
  // useful than "later".
  if (reason === 'rate_limited') {
    const resetAt = error?.data?.resetAt ? new Date(error.data.resetAt) : null;
    if (resetAt && !Number.isNaN(resetAt.getTime())) {
      return t('settings.installModuleErrorRateLimitedUntil', { time: formatTime(resetAt) });
    }
  }
  if (keys[reason]) return t(keys[reason]);
  // A 429 without a known reason (a proxy in front, an older server) still means
  // "too often" - not "failed".
  if (error?.status === 429) return t('settings.installModuleErrorTooManyAttempts');
  // A reason without its own sentence (a new one on the server) or no reason at
  // all: the app's sentence - offline, no permission, otherwise the general one
  // for this spot. Never the text of the server or of the browser (#1909); only
  // `bad_manifest` above knows it, as a detail about the module, not as a sentence.
  return errorSentence(error, 'settings.installModuleErrorGeneric');
}

/**
 * Message for a failed install (and for switching on in "Active modules": PATCH
 * enabled:true can name `busy` and `not_writable`, the same sentences as for
 * installing). Known `reason` values are localized; `bad_manifest` adds the
 * reason from the loader (English, but concrete: which field is missing). Unknown
 * ones get the app's sentence (#1909), never the server's text. Exported for the
 * tests and for modules-active.ts.
 */
export function installErrorText(error: unknown): string {
  return errorText(error as ApiError, REASON_KEYS);
}

/** Message for a failed delete (toast in "Active modules"). */
export function deleteErrorText(error: unknown): string {
  return errorText(error as ApiError, DELETE_REASON_KEYS);
}
