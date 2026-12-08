/**
 * Incremental Historical Candle Storage & Append Engine
 *
 * Rules:
 * 1. Zero initial bulk download: data is loaded lazily only when user requests a backtest.
 * 2. Single Persistent File per Symbol+Interval: Updates the existing file and appends new/missing data there without re-downloading a new file every time.
 * 3. Time-window constraints:
 *    - Daily ('1d'): Maximum 5 Years window ('1mo', '3mo', '6mo', '1y', '3y', '5y')
 *    - Hourly ('1h'): Maximum 1 Year window ('1wk', '1mo', '3mo', '6mo', '1y')
 *    - Intraday: Dhan Data APIs support up to 5 years; requests are chunked by the provider client.
 */

import fs from 'fs';
import path from 'path';
import { Candle } from '../types/trading';
import { normalizeTimeframe } from './realMarketDataEngine';
import { rangeToDurationMs } from './marketDataRanges';
import { getDataDirectory } from './dataDirectory';
export { rangeToDurationMs, rangeToMonths, getExpectedBarsForRange } from './marketDataRanges';

export interface CandleStoreData {
  symbol: string;
  interval: string;
  lastUpdated: number;
  updateCount?: number;
  candles: Candle[];
  dataProvider?: string;
}

export interface CandleStoreMetadata {
  fileName: string;
  symbol: string;
  interval: string;
  totalStoredBars: number;
  newlyAppendedBars: number;
  earliestBarTime: string;
  latestBarTime: string;
  lastUpdatedIso: string;
}

function getCacheDir(): string {
  if (typeof process !== 'undefined' && typeof window === 'undefined') {
    // On the server, a configured or default data-root failure must be visible;
    // silently falling back to a cwd-relative directory can fork the cache.
    return getDataDirectory('market_cache');
  }
  try {
    if (typeof process !== 'undefined') {
      return getDataDirectory('market_cache');
    }
  } catch {
    // browser sandbox
  }
  return 'data/market_cache';
}

/**
 * Ensure storage directory exists
 */
function ensureCacheDir() {
  try {
    const cacheDir = getCacheDir();
    if (fs && typeof fs.existsSync === 'function' && !fs.existsSync(cacheDir)) {
      fs.mkdirSync(cacheDir, { recursive: true });
    }
  } catch {
    // browser sandbox
  }
}

/**
 * Get cache file path for symbol and interval
 */
export function getCandleFilePath(symbol: string, interval: string): string {
  const safeSym = symbol.replace(/[^a-zA-Z0-9_-]/g, '_').toUpperCase();
  const safeInt = interval.toLowerCase();
  const cacheDir = getCacheDir();
  if (path && typeof path.join === 'function') {
    return path.join(cacheDir, `${safeSym}_${safeInt}.json`);
  }
  return `${cacheDir}/${safeSym}_${safeInt}.json`;
}

/**
 * Read cached candles from disk if file exists
 */
export function readCachedCandles(symbol: string, interval: string): CandleStoreData | null {
  try {
    if (!fs || typeof fs.readFileSync !== 'function') return null;
    ensureCacheDir();
    const filePath = getCandleFilePath(symbol, interval);
    if (!fs.existsSync(filePath)) return null;

    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.candles) && parsed.dataProvider === 'dhan-api-v2') {
      return parsed;
    }
  } catch (err) {
    console.warn(`Error reading candle cache for ${symbol} ${interval}:`, err);
  }
  return null;
}

/**
 * Save candles to the single existing file on disk (updates in-place)
 */
export function writeCachedCandles(
  symbol: string,
  interval: string,
  candles: Candle[],
  prevUpdateCount: number = 0
): void {
  try {
    if (!fs || typeof fs.writeFileSync !== 'function') return;
    ensureCacheDir();
    const filePath = getCandleFilePath(symbol, interval);
    const data: CandleStoreData = {
      symbol: symbol.toUpperCase(),
      interval: interval.toLowerCase(),
      lastUpdated: Date.now(),
      updateCount: prevUpdateCount + 1,
      candles,
      dataProvider: 'dhan-api-v2',
    };
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.warn(`Error saving candle cache for ${symbol} ${interval}:`, err);
  }
}

/**
 * Appends or updates a newly formed market candle in the existing file in real-time
 */
export function appendRealTimeCandle(
  symbol: string,
  interval: string,
  candle: Candle
): void {
  try {
    const cached = readCachedCandles(symbol, interval);
    let existingCandles = cached?.candles || [];
    
    if (existingCandles.length > 0) {
      const last = existingCandles[existingCandles.length - 1];
      if (last && (last.time === candle.time || Math.abs(last.timestamp - candle.timestamp) < 60000)) {
        last.high = Math.max(last.high, candle.high);
        last.low = Math.min(last.low, candle.low);
        last.close = candle.close;
        last.volume = candle.volume;
        writeCachedCandles(symbol, interval, existingCandles, cached?.updateCount || 1);
        return;
      }
    }
    const merged = mergeAndAppendCandles(existingCandles, [candle]);
    writeCachedCandles(symbol, interval, merged, cached?.updateCount || 1);
  } catch (err) {
    console.warn(`Error appending real-time candle for ${symbol} ${interval}:`, err);
  }
}

/**
 * List all currently stored cache files on disk without downloading anything
 */
export function listCachedFiles(): CandleStoreMetadata[] {
  try {
    if (!fs || typeof fs.readdirSync !== 'function') return [];
    ensureCacheDir();
    const cacheDir = getCacheDir();
    const files = fs.readdirSync(cacheDir).filter((f) => f.endsWith('.json'));
    const list: CandleStoreMetadata[] = [];
    for (const file of files) {
      try {
        const filePath = path && typeof path.join === 'function' ? path.join(cacheDir, file) : `${cacheDir}/${file}`;
        const raw = fs.readFileSync(filePath, 'utf-8');
        const parsed: CandleStoreData = JSON.parse(raw);
        if (parsed && parsed.dataProvider === 'dhan-api-v2' && Array.isArray(parsed.candles) && parsed.candles.length > 0) {
          list.push({
            fileName: file,
            symbol: parsed.symbol,
            interval: parsed.interval,
            totalStoredBars: parsed.candles.length,
            newlyAppendedBars: 0,
            earliestBarTime: parsed.candles[0].time,
            latestBarTime: parsed.candles[parsed.candles.length - 1].time,
            lastUpdatedIso: new Date(parsed.lastUpdated).toISOString(),
          });
        }
      } catch {
        // ignore malformed cache file
      }
    }
    return list;
  } catch {
    return [];
  }
}

/**
 * Merge and deduplicate existing candles with newly fetched incoming candles.
 * Updates the existing candle if timestamp or time matches, or appends chronologically.
 */
export function mergeAndAppendCandles(existing: Candle[], incoming: Candle[]): Candle[] {
  const map = new Map<number, Candle>();

  for (const c of existing) {
    if (c && typeof c.timestamp === 'number' && Number.isFinite(c.timestamp)) {
      map.set(c.timestamp, c);
    }
  }

  for (const c of incoming) {
    if (c && typeof c.timestamp === 'number' && Number.isFinite(c.timestamp)) {
      const existingBar = map.get(c.timestamp);
      if (existingBar) {
        map.set(c.timestamp, {
          ...c,
          high: Math.max(existingBar.high, c.high),
          low: Math.min(existingBar.low, c.low),
        });
      } else {
        map.set(c.timestamp, c);
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Enforces Dhan history windows across supported timeframes:
 * - Daily ('1d') and Weekly ('1w'): max 5 Years window ('5y')
 * - Hourly ('1h') and 4-Hour ('4h'): max 2 Years window ('2y')
 * - Intraday: max 2 months ('2mo')
 */
export function clampRangeForInterval(
  interval: string,
  requestedRange: string
): { clampedRange: string; maxAllowed: string; wasClamped: boolean } {
  const int = interval.toLowerCase();
  const req = (requestedRange || '1y').toLowerCase();

  if (int === '1d' || int === '1w' || int === 'daily' || int === 'weekly') {
    const validMultiYear = ['1mo', '3mo', '6mo', '1y', '2y', '3y', '5y'];
    if (validMultiYear.includes(req)) {
      return { clampedRange: req, maxAllowed: '5y', wasClamped: false };
    }
    return { clampedRange: '5y', maxAllowed: '5y', wasClamped: true };
  }

  if (int === '1h' || int === '4h') {
    const validHourly = ['1wk', '1mo', '3mo', '6mo', '1y', '2y'];
    if (validHourly.includes(req)) {
      return { clampedRange: req, maxAllowed: '2y', wasClamped: false };
    }
    return { clampedRange: '2y', maxAllowed: '2y', wasClamped: true };
  }

  const validIntraday = ['1d', '5d', '1wk', '1mo', '2mo'];
  if (validIntraday.includes(req)) {
    return { clampedRange: req, maxAllowed: '2mo', wasClamped: false };
  }
  return { clampedRange: '2mo', maxAllowed: '2mo', wasClamped: true };
}

/**
 * Formats a candle timestamp according to the interval
 */
export function formatCandleTime(date: Date, interval: string | number): string {
  const datePart = date.toISOString().split('T')[0];
  const isDailyOrWeekly = interval === '1d' || interval === 1440 || interval === '1D' || interval === '1w' || interval === 'weekly';
  if (isDailyOrWeekly) return datePart;

  const timePart = date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  return `${datePart} ${timePart}`;
}

/**
 * Slices a chronological candle array to the user's requested time window
 */
export function sliceCandlesToRange(candles: Candle[], range: string): Candle[] {
  if (!candles || candles.length === 0) return [];
  const latestTs = candles[candles.length - 1].timestamp;
  const durationMs = rangeToDurationMs(range);
  const cutoffTs = latestTs - durationMs;
  const sliced = candles.filter((c) => c.timestamp >= cutoffTs);
  return sliced.length >= 5 ? sliced : candles;
}

/**
 * Fetch or incrementally update candles for backtesting on user demand.
 * Never overwrites with a separate file — always updates and appends to `${SYMBOL}_${interval}.json`.
 */
export async function getOrUpdateCandles(
  symbol: string,
  interval: string,
  requestedRange: string,
  fetcher: (sym: string, range: string, int: string) => Promise<Candle[] | null>,
  forceAppendDelta: boolean = false
): Promise<{
  candles: Candle[];
  source: 'cache' | 'incremental_append' | 'initial_download';
  wasClamped: boolean;
  maxAllowed: string;
  clampedRange: string;
  meta: CandleStoreMetadata;
}> {
  const { clampedRange, maxAllowed, wasClamped } = clampRangeForInterval(interval, requestedRange);
  const cached = readCachedCandles(symbol, interval);
  const now = Date.now();
  const fileName = `${symbol.toUpperCase()}_${interval.toLowerCase()}.json`;

  if (cached && cached.candles.length > 0) {
    const earliestCandle = cached.candles[0];
    const latestCandle = cached.candles[cached.candles.length - 1];
    const storedSpanMs = latestCandle.timestamp - earliestCandle.timestamp;
    const requestedSpanMs = rangeToDurationMs(clampedRange);
    const hoursSinceLastCandle = (now - latestCandle.timestamp) / (1000 * 3600);
    const maxStalenessHours = interval === '1d' ? 12 : interval === '1h' ? 1 : 0.25;

    const hasCorruptedIntradayWicks =
      interval === '5m' &&
      cached.candles.filter((c) => c.close > 0 && (c.high - c.low) / c.close > 0.04).length >
        cached.candles.length * 0.2;
    const isInsufficientBars =
      cached.candles.length < (interval === '5m' ? 300 : 50) || hasCorruptedIntradayWicks;

    // Case A: User requested a wider historical window or existing file is truncated/corrupted
    // Fetch the wider range and merge/append into the existing file!
    if (requestedSpanMs > storedSpanMs * 1.15 || isInsufficientBars) {
      try {
        const widerCandles = await fetcher(symbol, clampedRange, interval);
        if (widerCandles && widerCandles.length > 0) {
          const prevCount = cached.candles.length;
          const merged = mergeAndAppendCandles(cached.candles, widerCandles);
          const newlyAppended = Math.max(0, merged.length - prevCount);
          writeCachedCandles(symbol, interval, merged, cached.updateCount || 1);
          const sliced = sliceCandlesToRange(merged, clampedRange);
          return {
            candles: sliced,
            source: 'incremental_append',
            wasClamped,
            maxAllowed,
            clampedRange,
            meta: {
              fileName,
              symbol: symbol.toUpperCase(),
              interval: interval.toLowerCase(),
              totalStoredBars: merged.length,
              newlyAppendedBars: newlyAppended,
              earliestBarTime: merged[0].time,
              latestBarTime: merged[merged.length - 1].time,
              lastUpdatedIso: new Date().toISOString(),
            },
          };
        }
      } catch (err) {
        console.warn(`Historical range expansion failed for ${symbol}, using existing file:`, err);
      }
    }

    // Case B: Existing file covers the range, has sufficient bars, and is fresh
    if (!forceAppendDelta && !isInsufficientBars && hoursSinceLastCandle < maxStalenessHours) {
      const sliced = sliceCandlesToRange(cached.candles, clampedRange);
      return {
        candles: sliced,
        source: 'cache',
        wasClamped,
        maxAllowed,
        clampedRange,
        meta: {
          fileName,
          symbol: symbol.toUpperCase(),
          interval: interval.toLowerCase(),
          totalStoredBars: cached.candles.length,
          newlyAppendedBars: 0,
          earliestBarTime: earliestCandle.time,
          latestBarTime: latestCandle.time,
          lastUpdatedIso: new Date(cached.lastUpdated).toISOString(),
        },
      };
    }

    // Case C: Incrementally fetch only the recent delta and append to the existing file
    try {
      const deltaRange = interval === '1d' ? '1mo' : '5d';
      const newCandles = await fetcher(symbol, deltaRange, interval);

      if (newCandles && newCandles.length > 0) {
        const prevCount = cached.candles.length;
        const merged = mergeAndAppendCandles(cached.candles, newCandles);
        const newlyAppended = Math.max(0, merged.length - prevCount);
        writeCachedCandles(symbol, interval, merged, cached.updateCount || 1);
        const sliced = sliceCandlesToRange(merged, clampedRange);
        return {
          candles: sliced,
          source: 'incremental_append',
          wasClamped,
          maxAllowed,
          clampedRange,
          meta: {
            fileName,
            symbol: symbol.toUpperCase(),
            interval: interval.toLowerCase(),
            totalStoredBars: merged.length,
            newlyAppendedBars: newlyAppended,
            earliestBarTime: merged[0].time,
            latestBarTime: merged[merged.length - 1].time,
            lastUpdatedIso: new Date().toISOString(),
          },
        };
      }
    } catch (err) {
      console.warn(`Delta append failed for ${symbol}, serving existing cached file:`, err);
    }

    const sliced = sliceCandlesToRange(cached.candles, clampedRange);
    return {
      candles: sliced,
      source: 'cache',
      wasClamped,
      maxAllowed,
      clampedRange,
      meta: {
        fileName,
        symbol: symbol.toUpperCase(),
        interval: interval.toLowerCase(),
        totalStoredBars: cached.candles.length,
        newlyAppendedBars: 0,
        earliestBarTime: earliestCandle.time,
        latestBarTime: latestCandle.time,
        lastUpdatedIso: new Date(cached.lastUpdated).toISOString(),
      },
    };
  }

  // Case D: File does not exist yet — create on user demand and store in single persistent file
  const downloaded = await fetcher(symbol, clampedRange, interval);
  if (downloaded && downloaded.length > 0) {
    const sorted = mergeAndAppendCandles([], downloaded);
    writeCachedCandles(symbol, interval, sorted, 0);
    const sliced = sliceCandlesToRange(sorted, clampedRange);
    return {
      candles: sliced,
      source: 'initial_download',
      wasClamped,
      maxAllowed,
      clampedRange,
      meta: {
        fileName,
        symbol: symbol.toUpperCase(),
        interval: interval.toLowerCase(),
        totalStoredBars: sorted.length,
        newlyAppendedBars: sorted.length,
        earliestBarTime: sorted[0].time,
        latestBarTime: sorted[sorted.length - 1].time,
        lastUpdatedIso: new Date().toISOString(),
      },
    };
  }

  return {
    candles: [],
    source: 'initial_download',
    wasClamped,
    maxAllowed,
    clampedRange,
    meta: {
      fileName,
      symbol: symbol.toUpperCase(),
      interval: interval.toLowerCase(),
      totalStoredBars: 0,
      newlyAppendedBars: 0,
      earliestBarTime: '-',
      latestBarTime: '-',
      lastUpdatedIso: new Date().toISOString(),
    },
  };
}
