import { withTx } from '../db/tx.ts';
import { createLogger } from '../logger.js';

const log = createLogger('SubscriptionRates');
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const FIXER_ENDPOINT = 'https://data.fixer.io/api/latest';

/** @param {import('../authorize/index.ts').Database} db - die Verbindung des Aufrufers (Spalten gelesen, Zeilen ungetypt) */
function cachedRates(db, baseCurrency, currencies) {
  const rows = /** @type {any[]} */ (db.prepare(`
    SELECT quote_currency, rate, fetched_at
    FROM subscription_exchange_rates
    WHERE base_currency = ?
  `).all(baseCurrency));
  const rates = Object.fromEntries(rows.map((row) => [row.quote_currency, row.rate]));
  rates[baseCurrency] = 1;
  const oldest = rows.reduce((value, row) => Math.min(value, Date.parse(row.fetched_at)), Infinity);
  const complete = currencies.every((currency) => rates[currency]);
  return {
    rates,
    fresh: complete && Number.isFinite(oldest) && Date.now() - oldest < CACHE_TTL_MS,
    fetchedAt: rows[0]?.fetched_at || null,
  };
}

/** @param {import('../authorize/index.ts').Database & import('../db/tx.ts').TxDatabase} db - die Verbindung des Aufrufers; geschrieben in withTx(db, ...) */
async function fetchFixerRates(db, baseCurrency, currencies) {
  const accessKey = process.env.FIXER_API_KEY?.trim();
  if (!accessKey) return null;
  const symbols = [...new Set([baseCurrency, ...currencies])].join(',');
  const url = new URL(FIXER_ENDPOINT);
  url.searchParams.set('access_key', accessKey);
  url.searchParams.set('symbols', symbols);

  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`Fixer returned HTTP ${response.status}.`);
  const payload = await response.json();
  if (!payload?.success || !payload?.rates || !payload?.base) {
    throw new Error(payload?.error?.info || 'Fixer returned an invalid response.');
  }

  const sourceBase = payload.base;
  const sourceToTarget = Number(payload.rates[baseCurrency] ?? (sourceBase === baseCurrency ? 1 : 0));
  if (!sourceToTarget) throw new Error(`Fixer did not return the ${baseCurrency} rate.`);

  const converted = { [baseCurrency]: 1 };
  for (const currency of currencies) {
    const sourceToCurrency = Number(payload.rates[currency] ?? (sourceBase === currency ? 1 : 0));
    if (sourceToCurrency > 0) converted[currency] = sourceToTarget / sourceToCurrency;
  }

  const fetchedAt = new Date().toISOString();
  const write = db.prepare(`
    INSERT INTO subscription_exchange_rates (base_currency, quote_currency, rate, fetched_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(base_currency, quote_currency)
    DO UPDATE SET rate = excluded.rate, fetched_at = excluded.fetched_at
  `);
  withTx(db, () => {
    for (const [currency, rate] of Object.entries(converted)) {
      write.run(baseCurrency, currency, rate, fetchedAt);
    }
  });
  return { rates: converted, fetchedAt, source: 'fixer' };
}

/** @param {import('../authorize/index.ts').Database & import('../db/tx.ts').TxDatabase} db - die Verbindung des Aufrufers */
async function getRates(db, baseCurrency, currencies, { refresh = false } = {}) {
  const unique = [...new Set(currencies.filter((currency) => currency !== baseCurrency))];
  const cached = cachedRates(db, baseCurrency, unique);
  if (!refresh && cached.fresh) return { ...cached, source: 'cache' };

  try {
    const fetched = await fetchFixerRates(db, baseCurrency, unique);
    if (fetched) return fetched;
  } catch (err) {
    log.warn(`Fixer refresh failed: ${err.message}`);
  }
  // Another request may have stored the rate while this one failed.
  const stored = cachedRates(db, baseCurrency, unique);
  return { ...stored, source: stored.fetchedAt ? 'stale-cache' : 'unavailable' };
}

/**
 * 1 `from` in `to` aus dem Kurs-Cache samt Abrufzeit, oder null - synchron,
 * ohne Abruf. Fuer Schreibpfade, die kein await vor ihren DB-Calls haben
 * duerfen (#2302: eine Darlehensrate auf ein Konto in dritter Waehrung), und
 * fuer das genaeherte Nettovermoegen, das sein Kursdatum nennt. Der Cache haelt
 * je Basis die Kurse ihrer Gegenwaehrungen (1 quote = rate base); eine Zeile in
 * der Gegenrichtung gilt umgekehrt.
 *
 * @param {import('../authorize/index.ts').Database} db  die Verbindung des Aufrufers
 */
function cachedRateInfo(db, from, to) {
  if (from === to) return { rate: 1, fetchedAt: null };
  const read = db.prepare(
    'SELECT rate, fetched_at FROM subscription_exchange_rates WHERE base_currency = ? AND quote_currency = ?',
  );
  const direct = /** @type {any} */ (read.get(to, from));
  if (Number(direct?.rate) > 0) return { rate: Number(direct.rate), fetchedAt: direct.fetched_at };
  const inverse = /** @type {any} */ (read.get(from, to));
  if (Number(inverse?.rate) > 0) return { rate: 1 / Number(inverse.rate), fetchedAt: inverse.fetched_at };
  return null;
}

/**
 * Nur der Kurs aus cachedRateInfo(), oder null.
 * @param {import('../authorize/index.ts').Database} db
 */
function cachedRate(db, from, to) {
  return cachedRateInfo(db, from, to)?.rate ?? null;
}

export { getRates, cachedRate, cachedRateInfo };
