/**
 * Module: Third-party modules API
 * Purpose: Authenticated discovery, admin toggles, protected module asset delivery,
 *          and admin-only install/delete from Settings (ZIP upload or GitHub URL) -
 *          the latter only where the operator set MODULES_ALLOW_WEB_INSTALL, and
 *          enabling a module only from a browser session (DECISIONS.md, 12).
 * Dependencies: express, express-rate-limit, server/services/modules.js,
 *               server/services/module-install.js, server/services/module-github.js
 */

import express from 'express';
import path from 'node:path';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { requireAdmin } from '../auth.js';
import { isAdminRequest } from '../middleware/require-admin.js';
import { validateRequest } from '../api/validate-request.ts';
import { createLogger } from '../logger.js';
import { get as getDb } from '../db.js';
import { MODULES_DIR, listModules, normalizeCommitSha, resolveAssetPath, setModuleEnabled } from '../services/modules.js';
import {
  InstallError,
  MAX_ZIP_MB,
  WEB_INSTALL_ENV,
  deleteModule,
  installFilesUnlocked,
  installFromZip,
  isPersistent,
  isWebInstallEnabled,
  isWritable,
  unpackArchive,
  withInstallLock,
} from '../services/module-install.js';
import { createGithubInstaller } from '../services/module-github.js';

const router = express.Router();
const log = createLogger('Modules');

// Installing a module downloads or unpacks up to 20 MB and writes it to disk.
// The global API limiter (300/min) is sized for reading lists, not for that,
// so the two install routes carry two budgets of their own. Both are keyed per
// user (the routes sit behind requireAuth), IP only as a fallback, and both
// answer with the same reason: to the admin it is one sentence, "you installed
// a lot, wait a few minutes". GitHub's `rate_limited` is a different one
// ("GitHub refuses this server for a while"), and the UI says so.
const INSTALL_WINDOW_MS = 10 * 60_000;
const installLimiterKey = (req) => (req.authUserId ? `user:${req.authUserId}` : ipKeyGenerator(req.ip || ''));
const installLimiterOptions = {
  windowMs: INSTALL_WINDOW_MS,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: installLimiterKey,
  message: { error: 'Too many module installs. Please wait a few minutes.', code: 429, reason: 'install_rate_limited' },
};

// The install budget: ten installs in ten minutes is more than any admin needs
// by hand. The two answers that are a question back to the admin do not count:
// 409 (already installed - replace?) and 422 (several modules - which one?) are
// half of one install, and an admin answering them should not burn the budget.
// Everything else counts, failures included: a typo'd URL or a broken ZIP still
// cost a download or an unpack. In express-rate-limit v8, skipFailedRequests
// takes the hit back for every request this function calls unsuccessful (and
// for one the client aborted before the answer).
const installLimiter = rateLimit({
  ...installLimiterOptions,
  max: 10,
  skipFailedRequests: true,
  requestWasSuccessful: (_req, res) => ![409, 422].includes(res.statusCode),
});

// The attempt budget: what keeps a stolen session or a script from turning the
// server into a download loop. The exemption above cannot do that on its own,
// because a 409 or a 422 is known only AFTER the work: `exists`,
// `not_web_installed` and `not_a_module` come after the download, the unpack
// and the staged copy on disk, `multiple` after the download and the unpack,
// and a `busy` ZIP upload has still been read into memory. A loop that asks
// "replace?" forever would never be counted. So this one counts every request
// that gets as far as the work, whatever it answers. Thirty is the install
// budget times the three requests one install can honestly take (which
// module? - replace? - install), so installing by hand reaches the install
// budget first. It stands before installLimiter in both routes: a request it
// refuses is not an install and must not be counted as one.
const installAttemptLimiter = rateLimit({
  ...installLimiterOptions,
  max: 30,
});

/**
 * The operator's switch (DECISIONS.md, 12): installing and deleting from
 * Settings exist only where MODULES_ALLOW_WEB_INSTALL is set. First in the
 * chain and before the body is read, so a shut installation never takes the
 * 20 MB upload it would then refuse. GET /install/info stays open and reports
 * `webInstall: false`, which is how the page learns to show the manual way.
 */
function requireWebInstall(_req, res, next) {
  if (isWebInstallEnabled()) return next();
  return res.status(403).json({
    error: `Installing modules from Settings is switched off on this server. The operator can turn it on with ${WEB_INSTALL_ENV}=true.`,
    code: 403,
    reason: 'module_web_install_disabled',
  });
}

/**
 * Install, delete and ENABLE only from a signed-in browser session.
 *
 * Installing a module puts same-origin JavaScript in front of every member;
 * enabling one is the step that makes it live, and deleting one is
 * irreversible. An admin API token is a long-lived secret that lives in
 * scripts, CI and MCP clients (the MCP bridge calls this API with the client's
 * token), and a leaked one should not be able to plant code in the household
 * or switch planted code on. The browser path also carries CSRF protection and
 * 2FA at sign-in. Checked before the body is read, so a refused request never
 * uploads 20 MB. Disabling by token stays allowed: taking code away is the
 * safe direction.
 */
function sessionRefusal(res, what) {
  return res.status(403).json({
    error: `${what} is only possible from a signed-in browser session, not with an API token.`,
    code: 403,
    reason: 'module_session_required',
  });
}

function requireBrowserSession(req, res, next) {
  if (req.authMethod === 'session') return next();
  return sessionRefusal(res, 'Installing or deleting modules');
}

const zipBodyParser = express.raw({
  type: ['application/zip', 'application/octet-stream', 'application/x-zip-compressed'],
  limit: `${MAX_ZIP_MB}mb`,
});

// Handled here and not by the global body-error handler: that one names
// MAX_UPLOAD_MB, which is the document limit, not the archive limit.
// Every body-parser failure gets a stable reason here too; passed on, they
// would reach the global handler and come back without one.
function parseZipBody(req, res, next) {
  zipBodyParser(req, res, (err) => {
    if (!err) return next();
    if (err.type === 'entity.too.large') {
      return res.status(413).json({
        error: `The module archive is too large. The limit is ${MAX_ZIP_MB} MB.`,
        code: 413,
        reason: 'too_large',
      });
    }
    if (err.type === 'encoding.unsupported') {
      return res.status(415).json({
        error: 'The upload uses a Content-Encoding the server does not accept. Send the ZIP file as it is.',
        code: 415,
        reason: 'unsupported_encoding',
      });
    }
    if (err.type === 'request.aborted' || err.type === 'request.size.invalid') {
      return res.status(400).json({ error: 'The upload was incomplete.', code: 400, reason: 'corrupt' });
    }
    return next(err);
  });
}

// An InstallError is an expected refusal with its own status, sentence and
// reason. Anything else is a raw error whose text may name a server path: it
// goes on to the central error handler, which logs it and answers 500 with its
// fixed sentence (#2810).
function sendInstallError(res, err) {
  if (err instanceof InstallError) {
    return res.status(err.status).json({ error: err.message, code: err.status, reason: err.reason, ...err.extra });
  }
  throw err;
}

function wantsOverwrite(value) {
  return value === true || value === '1' || value === 'true';
}

function optionalString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

// For `path` an empty string is a value: it selects the module at the archive
// root (see locateModule). Only a missing or non-string value means "not given".
function pathOption(value) {
  return typeof value === 'string' ? value : undefined;
}

// The module arrives disabled either way (`data.install.approved` is false);
// there is no field for it because there is no case in which it is not so.
function installBody(result) {
  return { data: result.module, replaced: result.replaced, skipped: result.skipped };
}

// Static /install/* paths before any /:id route.
//
// validateRequest() (#2810) stands after the admin gate, the web-install switch,
// the session gate and both rate limiters: a member gets 403, never a 400 that
// names fields, and a refused request counts against the limits like any other
// failed attempt. On the ZIP route it stands BEFORE parseZipBody: it checks
// only the query (the archive is no JSON body), so a bad `overwrite` or `path`
// is refused before up to the archive limit is read into memory.
router.get('/install/info', requireAdmin, validateRequest(), async (_req, res) => {
  const [writable, persistent] = await Promise.all([isWritable(), isPersistent()]);
  res.json({ data: { writable, persistent, webInstall: isWebInstallEnabled(), maxZipMb: MAX_ZIP_MB } });
});

router.post('/install/zip', requireAdmin, requireWebInstall, requireBrowserSession, installAttemptLimiter, installLimiter, validateRequest(), parseZipBody, async (req, res) => {
  try {
    const db = getDb();
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw new InstallError('not_zip', 'Send the module ZIP file as the request body with Content-Type application/zip.');
    }
    const result = await installFromZip(db, req.body, {
      overwrite: wantsOverwrite(req.query.overwrite),
      path: pathOption(req.query.path),
      userId: req.authUserId,
    });
    res.status(201).json(installBody(result));
  } catch (err) {
    sendInstallError(res, err);
  }
});

router.post('/install/github', requireAdmin, requireWebInstall, requireBrowserSession, installAttemptLimiter, installLimiter, validateRequest(), async (req, res) => {
  try {
    const db = getDb();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (typeof body.url !== 'string' || !body.url.trim()) {
      throw new InstallError('bad_url', 'Enter a GitHub repository URL such as https://github.com/owner/repo.');
    }
    const result = await withInstallLock(async () => {
      const gh = await createGithubInstaller().fetchArchive(body.url, {
        ref: optionalString(body.ref),
        path: pathOption(body.path),
      });
      const { files, comment } = unpackArchive(gh.buffer);
      // GitHub writes the commit SHA as the zipball's archive comment (git
      // archive stores the commit id there). Read from the archive itself, it
      // names exactly the bytes being installed: resolving the ref through the
      // API first could name a different commit if the branch moved before the
      // download, and would cost a request against the rate limit (#2064).
      // Optional: a missing or odd comment only means the details view shows
      // no commit and a replace offers no compare link.
      const commit = normalizeCommitSha(comment);
      return installFilesUnlocked(db, files, {
        source: 'github',
        overwrite: wantsOverwrite(body.overwrite),
        // null = nobody named a folder: let the installer look for the module.
        path: gh.path ?? undefined,
        userId: req.authUserId,
        meta: { url: gh.url, ref: gh.ref, commit },
      });
    });
    res.status(201).json(installBody(result));
  } catch (err) {
    sendInstallError(res, err);
  }
});

router.get('/', validateRequest(), async (req, res) => {
  const db = getDb();
  const admin = isAdminRequest(req) && req.query.admin === '1';
  const modules = await listModules(db, { admin });
  res.json({ data: modules });
});

router.patch('/:id', requireAdmin, validateRequest(), async (req, res) => {
  // `enabled` is a boolean and required by the schema of the operation (#2810).
  // Only the ON direction needs the session: it is the approval that makes
  // installed code live (see requireBrowserSession). Not a middleware, because
  // the direction is in the body.
  if (req.body.enabled && req.authMethod !== 'session') {
    return sessionRefusal(res, 'Enabling a module');
  }
  try {
    const db = getDb();
    const module = await setModuleEnabled(db, req.params.id, req.body.enabled);
    res.json({ data: module });
  } catch (err) {
    const status = err.status || 500;
    // A 5xx without a reason is a raw filesystem or database error, and its
    // message names the absolute path it failed on (EACCES on the temp file
    // under modules/): it goes on to the central error handler, which logs it
    // and answers with its fixed sentence. With a reason the service wrote the
    // sentence itself (409 `busy`, 503 `not_writable`) and the page picks its
    // text by the reason.
    const known = Boolean(err.reason) || status < 500;
    if (!known) throw err;
    if (status >= 500) log.error('Module update failed:', err);
    res.status(status).json({
      error: err.message || 'Module update failed.',
      code: status,
      ...(err.reason ? { reason: err.reason } : {}),
    });
  }
});

router.delete('/:id', requireAdmin, requireWebInstall, requireBrowserSession, validateRequest(), async (req, res) => {
  try {
    const db = getDb();
    const result = await deleteModule(db, req.params.id, { userId: req.authUserId });
    res.json({ data: result });
  } catch (err) {
    sendInstallError(res, err);
  }
});

router.get('/assets/:id/{*assetPath}', validateRequest(), async (req, res) => {
  try {
    const db = getDb();
    const relPath = Array.isArray(req.params.assetPath)
      ? req.params.assetPath.join('/')
      : String(req.params.assetPath || '');
    const assetPath = await resolveAssetPath(db, req.params.id, relPath);
    const ext = path.extname(assetPath).toLowerCase();
    if (ext === '.js') res.type('text/javascript');
    else if (ext === '.css') res.type('text/css');
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    // root-Option statt absolutem Pfad: sendFile ohne root laesst `send` JEDES
    // Segment des absoluten Pfads auf Dotfiles pruefen - liegt MODULES_DIR unter
    // einem Dot-Verzeichnis (z. B. ~/.claude/...), wuerde jedes Asset 500 liefern.
    // Mit root prueft `send` nur den relativen Teil; resolveAssetPath hat den
    // Pfad bereits validiert (Traversal-Schutz, Existenz, Confinement).
    const moduleRoot = path.join(MODULES_DIR, req.params.id);
    res.sendFile(path.relative(moduleRoot, assetPath), { root: moduleRoot });
  } catch (err) {
    const status = err.status || 500;
    // Like PATCH /:id: only resolveAssetPath's own 4xx keep their sentence; a
    // raw filesystem error (no status) names the absolute path of modules/ and
    // goes on to the central error handler with its fixed sentence (Phase 0
    // section H, #2810).
    if (status >= 500) throw err;
    res.status(status).json({ error: err.message || 'Module asset failed.', code: status });
  }
});

export default router;
