import { test, describe } from 'node:test';
import assert from 'node:assert';
import {
  clampRangeForInterval,
  mergeAndAppendCandles,
  sliceCandlesToRange,
  rangeToMonths,
  getExpectedBarsForRange,
  formatCandleTime,
} from './candleStore';
import { Candle } from '../types/trading';

describe('Incremental Candle Storage & Window Clamping Tests', () => {
  test('clampRangeForInterval enforces 5-Year maximum for Daily (1d) run', () => {
    const res5y = clampRangeForInterval('1d', '5y');
    assert.strictEqual(res5y.clampedRange, '5y');
    assert.strictEqual(res5y.wasClamped, false);

    const res1y = clampRangeForInterval('1d', '1y');
    assert.strictEqual(res1y.clampedRange, '1y');
    assert.strictEqual(res1y.wasClamped, false);

    const res10y = clampRangeForInterval('1d', '10y');
    assert.strictEqual(res10y.clampedRange, '5y');
    assert.strictEqual(res10y.wasClamped, true);
    assert.strictEqual(res10y.maxAllowed, '5y');
  });

  test('clampRangeForInterval enforces 2-Year maximum for Hourly (1h) run', () => {
    const resHourly1y = clampRangeForInterval('1h', '1y');
    assert.strictEqual(resHourly1y.clampedRange, '1y');
    assert.strictEqual(resHourly1y.wasClamped, false);

    const resHourly3y = clampRangeForInterval('1h', '3y');
    assert.strictEqual(resHourly3y.clampedRange, '2y');
    assert.strictEqual(resHourly3y.wasClamped, true);
    assert.strictEqual(resHourly3y.maxAllowed, '2y');

    const resHourly5y = clampRangeForInterval('1h', '5y');
    assert.strictEqual(resHourly5y.clampedRange, '2y');
    assert.strictEqual(resHourly5y.wasClamped, true);
  });

  test('mergeAndAppendCandles appends new bars and deduplicates matching timestamps', () => {
    const existing: Candle[] = [
      { time: '2024-01-01', timestamp: 1000, open: 100, high: 105, low: 99, close: 102, volume: 1000 },
      { time: '2024-01-02', timestamp: 2000, open: 102, high: 108, low: 101, close: 107, volume: 1200 },
    ];

    const incoming: Candle[] = [
      { time: '2024-01-02', timestamp: 2000, open: 102, high: 109, low: 101, close: 108, volume: 1300 },
      { time: '2024-01-03', timestamp: 3000, open: 108, high: 112, low: 107, close: 110, volume: 1500 },
    ];

    const merged = mergeAndAppendCandles(existing, incoming);
    assert.strictEqual(merged.length, 3, 'Should have exactly 3 unique timestamp bars');
    assert.strictEqual(merged[0].timestamp, 1000);
    assert.strictEqual(merged[1].timestamp, 2000);
    assert.strictEqual(merged[1].close, 108, 'Should take updated price for matching timestamp');
    assert.strictEqual(merged[2].timestamp, 3000);
    assert.strictEqual(merged[2].time, '2024-01-03');

    const day1: Candle = { time: '09:15', timestamp: 1700000000000, open: 100, high: 101, low: 99, close: 100, volume: 100 };
    const day2: Candle = { time: '09:15', timestamp: 1700086400000, open: 105, high: 106, low: 104, close: 105, volume: 100 };
    const mergedIntraday = mergeAndAppendCandles([day1], [day2]);
    assert.strictEqual(mergedIntraday.length, 2, 'Distinct days at 09:15 must NOT collapse into one candle');
  });

  test('sliceCandlesToRange slices stored archive to requested window without re-downloading', () => {
    const dayMs = 86400 * 1000;
    const now = Date.now();
    const fiveYearsCandles: Candle[] = Array.from({ length: 500 }, (_, idx) => {
      const ts = now - (500 - idx) * dayMs;
      return {
        time: new Date(ts).toISOString().split('T')[0],
        timestamp: ts,
        open: 1000,
        high: 1010,
        low: 990,
        close: 1005,
        volume: 10000,
      };
    });

    const oneMonthSlice = sliceCandlesToRange(fiveYearsCandles, '1mo');
    assert(oneMonthSlice.length <= 33 && oneMonthSlice.length >= 28, '1mo slice should contain ~31 days');
    const oneYearSlice = sliceCandlesToRange(fiveYearsCandles, '1y');
    assert(oneYearSlice.length <= 367 && oneYearSlice.length >= 360, '1y slice should contain ~365 days');
  });

  test('rangeToMonths converts window strings accurately', () => {
    assert.strictEqual(rangeToMonths('5y'), 60);
    assert.strictEqual(rangeToMonths('1y'), 12);
    assert.strictEqual(rangeToMonths('6mo'), 6);
    assert.strictEqual(rangeToMonths('1mo'), 1);
  });

  test('getExpectedBarsForRange maps window bars without duplicate hardcoded logic', () => {
    assert.strictEqual(getExpectedBarsForRange('5y', '1d'), 1236);
    assert.strictEqual(getExpectedBarsForRange('1y', '1d'), 250);
    assert.strictEqual(getExpectedBarsForRange('1y', '1h'), 1500);
    assert.strictEqual(getExpectedBarsForRange('6mo', '1h'), 750);
  });

  test('formatCandleTime formats dates based on interval', () => {
    const sampleDate = new Date('2026-10-24T09:15:00.000Z');
    assert.strictEqual(formatCandleTime(sampleDate, '1d'), '2026-10-24');
    const hourlyStr = formatCandleTime(sampleDate, '1h');
    assert.ok(hourlyStr.startsWith('2026-10-24 '));
  });
});
