/**
 * Tells the writer what its own request moved (#2994): `X-Live-Receipt:
 * area:before:after`. The page that wrote has already drawn the change, so its
 * next poll does not load a second time.
 *
 * ONLY WHEN THE HANDLER ANSWERS WITHOUT WAITING. Then nothing can have written
 * between the two readings. A handler that awaits first gets no receipt, and the
 * writer loads once more than needed - never once less.
 */
import * as db from '../db.js';
import { liveVersions } from '../services/live-versions.ts';

export function liveReceipt(req: any, res: any, next: () => void) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const before = new Map(liveVersions(db.get(), req).map((row) => [row.area, row.version]));
  let synchronous = true;
  const writeHead = res.writeHead;
  res.writeHead = function (this: unknown, ...args: any[]) {
    if (synchronous) {
      const moved = liveVersions(db.get(), req)
        .filter((row) => row.version !== before.get(row.area))
        .map((row) => `${row.area}:${before.get(row.area)}:${row.version}`);
      if (moved.length) res.setHeader('X-Live-Receipt', moved.join(','));
    }
    return writeHead.apply(this, args);
  };
  next();
  synchronous = false;
}
