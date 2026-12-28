#!/usr/bin/env node
/**
 * Module: image build - fill Node's compile cache
 * Purpose: at every start Node strips the types of the .ts modules and compiles
 *          the whole module graph again, about half of the start time. The
 *          Dockerfile runs this once with NODE_COMPILE_CACHE set: it starts the
 *          server on an empty throwaway database, stops it as soon as it
 *          listens, and Node writes the compiled code on exit.
 *          Node checks every entry against its source, so a stale entry is
 *          ignored, never run.
 * Run: NODE_COMPILE_CACHE=<dir> node scripts/warm-compile-cache.mjs
 */

import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'yuvomi-warm-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

Object.assign(process.env, {
  DB_PATH: join(dir, 'warm.db'),
  DB_ENCRYPTION_AUTO_KEY: 'false',
  SESSION_SECRET: randomBytes(32).toString('hex'),
  BACKUP_ENABLED: 'false',
  BIND_ADDRESS: '127.0.0.1',
  PORT: '0',
});

const { server } = await import('../server/index.js');
// The server's own shutdown closes the database and exits.
server.once('listening', () => process.emit('SIGTERM'));
