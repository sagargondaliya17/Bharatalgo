import type { Candle } from '../types/trading';

export interface PaperQuoteSample {
  symbol: string;
  price: number;
  timestamp: number;
}

interface OpenSampleCandle extends Candle {
  symbol: string;
  sampleCount: number;
  lastSampleAt: number;
}

function epochMilliseconds(value: number): number {
  return value < 1_000_000_000_000 ? value * 1000 : value;
}

function formatIstMinute(timestamp: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}`;
}

function istTradingMinute(timestamp: number): { date: string; minute: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    minute: Number(values.hour) * 60 + Number(values.minute),
  };
}

/**
 * Builds clearly identified minute bars from repeated Dhan last-price samples.
 * It does not fill minutes that had no samples and never writes to historical
 * market-data stores. A bar closes only when a later minute is observed.
 */
export class PaperQuoteCandleBuilder {
  private readonly openBySymbol = new Map<string, OpenSampleCandle>();

  addSample(sample: PaperQuoteSample): (Candle & { symbol: string }) | null {
    const symbol = sample.symbol.trim().toUpperCase();
    const timestamp = epochMilliseconds(sample.timestamp);
    if (!/^[A-Z0-9._-]{1,32}$/.test(symbol) || !Number.isFinite(timestamp) || timestamp <= 0 ||
        !Number.isFinite(sample.price) || sample.price <= 0) return null;

    const minuteStart = Math.floor(timestamp / 60_000) * 60_000;
    const current = this.openBySymbol.get(symbol);
    if (!current) {
      this.openBySymbol.set(symbol, {
        symbol, timestamp: minuteStart, time: formatIstMinute(minuteStart),
        open: sample.price, high: sample.price, low: sample.price, close: sample.price, volume: 0,
        sampleCount: 1, lastSampleAt: timestamp,
      });
      return null;
    }
    if (minuteStart < current.timestamp) return null;
    if (minuteStart === current.timestamp) {
      if (timestamp <= current.lastSampleAt) return null;
      current.high = Math.max(current.high, sample.price);
      current.low = Math.min(current.low, sample.price);
      current.close = sample.price;
      current.sampleCount++;
      current.lastSampleAt = timestamp;
      return null;
    }

    const { sampleCount, lastSampleAt: _lastSampleAt, ...closed } = current;
    this.openBySymbol.set(symbol, {
      symbol, timestamp: minuteStart, time: formatIstMinute(minuteStart),
      open: sample.price, high: sample.price, low: sample.price, close: sample.price, volume: 0,
      sampleCount: 1, lastSampleAt: timestamp,
    });
    return sampleCount >= 2 ? closed : null;
  }
}

/**
 * Aggregate complete quote-sampled 1-minute bars for supported intraday frames.
 * Incomplete time buckets are dropped; no missing minute is fabricated.
 */
export function aggregateCompletePaperCandles(candles: Candle[], interval: '1m' | '5m' | '15m'): Candle[] {
  const sorted = [...candles].filter((candle) => Number.isFinite(candle.timestamp))
    .sort((a, b) => a.timestamp - b.timestamp);
  if (interval === '1m') return sorted;
  const width = interval === '5m' ? 5 : 15;
  const buckets = new Map<string, Candle[]>();
  for (const candle of sorted) {
    const timestamp = epochMilliseconds(candle.timestamp);
    const { date, minute } = istTradingMinute(timestamp);
    const sessionStart = 9 * 60 + 15;
    const sessionEnd = 15 * 60 + 30;
    if (minute < sessionStart || minute >= sessionEnd) continue;
    const bucketStartMinute = sessionStart + Math.floor((minute - sessionStart) / width) * width;
    const bucketTimestamp = timestamp - (minute - bucketStartMinute) * 60_000;
    const key = `${date}:${bucketStartMinute}`;
    const list = buckets.get(key) || [];
    list.push({ ...candle, timestamp: Math.floor(timestamp / 60_000) * 60_000 });
    buckets.set(key, list);
    // Keep a stable UTC timestamp for the resulting IST-aligned session bucket.
    void bucketTimestamp;
  }

  const aggregated: Candle[] = [];
  for (const [key, values] of buckets) {
    const [date, startText] = key.split(':');
    const startMinute = Number(startText);
    if (values.length !== width) continue;
    const ordered = [...values].sort((a, b) => a.timestamp - b.timestamp);
    const firstTimestamp = ordered[0].timestamp;
    if (ordered.some((candle, index) => candle.timestamp !== firstTimestamp + index * 60_000)) continue;
    const [year, month, day] = date.split('-').map(Number);
    const bucketTimestamp = Date.UTC(year, month - 1, day, Math.floor(startMinute / 60), startMinute % 60) - 330 * 60_000;
    const time = formatIstMinute(bucketTimestamp);
    aggregated.push({
      time, timestamp: bucketTimestamp,
      open: ordered[0].open,
      high: Math.max(...ordered.map((candle) => candle.high)),
      low: Math.min(...ordered.map((candle) => candle.low)),
      close: ordered[ordered.length - 1].close,
      volume: ordered.reduce((total, candle) => total + candle.volume, 0),
    });
  }
  return aggregated.sort((a, b) => a.timestamp - b.timestamp);
}

