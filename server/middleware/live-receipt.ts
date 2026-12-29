/**
 * Tells the writer what its own request moved (#2994): `X-Live-Receipt:
 * area:before:after`. The page that wrote has already drawn the change, so its
 * next poll does not load a second time.
 *
 * ONLY WHEN THE HANDLER ANSWERS WITHOUT WAITING. Then nothing can have written
 * between the two readings. A handler that awaits first gets no receipt, and the
 * writer loads once more than needed - never once less.
 *
 * THE RECEIPT NEVER DECIDES ABOUT THE WRITE. Reading the numbers writes (it counts
 * the notes of migration 307) and can fail on a full disk or a locked file. Before
 * the handler that must not refuse the request, and after it a write that is already
 * committed must not be answered as failed: there is no receipt then.
 */
import * as db from '../db.js';
import { createLogger } from '../logger.js';
import { liveVersions } from '../services/live-versions.ts';

const log = createLogger('Live');

function numbers(req: any): Map<string, number> | null {
  try {
    return new Map(liveVersions(db.get(), req).map((row) => [row.area, row.version]));
  } catch (err) {
    log.warn('No receipt, the change numbers cannot be read:', (err as Error)?.message);
    return null;
  }
}

export function liveReceipt(req: any, res: any, next: () => void) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const before = numbers(req);
  if (!before) return next();
  let synchronous = true;
  const writeHead = res.writeHead;
  res.writeHead = function (this: unknown, ...args: any[]) {
    if (synchronous) {
      const moved = [...numbers(req) ?? []]
        .filter(([area, version]) => version !== before.get(area))
        .map(([area, version]) => `${area}:${before.get(area)}:${version}`);
      if (moved.length) res.setHeader('X-Live-Receipt', moved.join(','));
    }
    return writeHead.apply(this, args);
  };
  next();
  synchronous = false;
}
