import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  resolveExchangeTicker,
  normalizeTimeframe,
  aggregateCandles,
  getNearestThursdayExpiry,
} from './realMarketDataEngine';
import {
  clampRangeForInterval,
  appendRealTimeCandle,
  readCachedCandles,
  getExpectedBarsForRange,
} from './candleStore';
import { Candle } from '../types/trading';

describe('Real Market Data Engine & Multi-Timeframe Resampling', () => {
  it('resolves canonical tickers for Indian indices and NSE equities', () => {
    assert.strictEqual(resolveExchangeTicker('NIFTY').ticker, '^NSEI');
    assert.strictEqual(resolveExchangeTicker('BANKNIFTY').ticker, '^NSEBANK');
    assert.strictEqual(resolveExchangeTicker('FINNIFTY').ticker, 'NIFTY_FIN_SERVICE.NS');
    assert.strictEqual(resolveExchangeTicker('MIDCPNIFTY').ticker, 'NIFTY_MID_SELECT.NS');
    assert.strictEqual(resolveExchangeTicker('SENSEX').ticker, '^BSESN');

    // Equities
    assert.strictEqual(resolveExchangeTicker('RELIANCE').ticker, 'RELIANCE.NS');
    assert.strictEqual(resolveExchangeTicker('TCS').ticker, 'TCS.NS');
    assert.strictEqual(resolveExchangeTicker('TATACONSUM').ticker, 'TATACONSUM.NS');
  });

  it('normalizes all 7 requested timeframes and aliases', () => {
    assert.strictEqual(normalizeTimeframe('5m'), '5m');
    assert.strictEqual(normalizeTimeframe('15m'), '15m');
    assert.strictEqual(normalizeTimeframe('30m'), '30m');
    assert.strictEqual(normalizeTimeframe('1h'), '1h');
    assert.strictEqual(normalizeTimeframe('4h'), '4h');
    assert.strictEqual(normalizeTimeframe('1d'), '1d');
    assert.strictEqual(normalizeTimeframe('daily'), '1d');
    assert.strictEqual(normalizeTimeframe('1D'), '1d');
    assert.strictEqual(normalizeTimeframe('1w'), '1w');
    assert.strictEqual(normalizeTimeframe('weekly'), '1w');
  });

  it('aggregates lower-timeframe real candles into higher-timeframe bars mathematically', () => {
    // Construct 3 5-minute candles within the same 15-minute bucket (09:15 - 09:30)
    const baseTs = 1700000100000 - (1700000100000 % (15 * 60 * 1000)); // Exactly aligned to 15m boundary
    const base5mCandles: Candle[] = [
      {
        time: '09:15',
        timestamp: baseTs,
        open: 24500,
        high: 24530,
        low: 24490,
        close: 24520,
        volume: 1000,
      },
      {
        time: '09:20',
        timestamp: baseTs + 300000,
        open: 24520,
        high: 24560,
        low: 24510,
        close: 24550,
        volume: 1500,
      },
      {
        time: '09:25',
        timestamp: baseTs + 600000,
        open: 24550,
        high: 24570,
        low: 24540,
        close: 24565,
        volume: 2000,
      },
    ];

    // Aggregate into 15m (3 bars of 5m)
    const aggregated15m = aggregateCandles(base5mCandles, '15m');
    assert.strictEqual(aggregated15m.length, 1);
    const bar = aggregated15m[0];
    assert.strictEqual(bar.open, 24500, 'Bar open must match first 5m open');
    assert.strictEqual(bar.high, 24570, 'Bar high must match maximum high');
    assert.strictEqual(bar.low, 24490, 'Bar low must match minimum low');
    assert.strictEqual(bar.close, 24565, 'Bar close must match last 5m close');
    assert.strictEqual(bar.volume, 4500, 'Bar volume must sum all constituent volumes');
  });

  it('computes nearest weekly Thursday expiry', () => {
    const ref = new Date('2026-10-19T10:00:00Z'); // Monday
    const exp = getNearestThursdayExpiry(ref);
    const expDate = new Date(exp);
    assert.strictEqual(expDate.getDay(), 4, 'Expiry day must be Thursday (4)');
  });

  it('enforces incremental storage rules with 5-year maximum window', () => {
    const dailyClamp = clampRangeForInterval('1d', '5y');
    assert.strictEqual(dailyClamp.clampedRange, '5y');
    assert.strictEqual(dailyClamp.wasClamped, false);

    const weeklyClamp = clampRangeForInterval('1w', '5y');
    assert.strictEqual(weeklyClamp.clampedRange, '5y');
    assert.strictEqual(weeklyClamp.wasClamped, false);

    const hourlyClamp = clampRangeForInterval('1h', '5y');
    assert.strictEqual(hourlyClamp.clampedRange, '2y');
    assert.strictEqual(hourlyClamp.wasClamped, true);

    const intradayClamp = clampRangeForInterval('5m', '5y');
    assert.strictEqual(intradayClamp.clampedRange, '2mo');
    assert.strictEqual(intradayClamp.wasClamped, true);
  });

  it('appends real-time market bars to persistent store without re-creating files', () => {
    const testSym = 'TEST_ACC';
    const testBar: Candle = {
      time: '2026-10-27 15:30',
      timestamp: 1793100000000,
      open: 24750,
      high: 24780,
      low: 24740,
      close: 24775,
      volume: 120000,
    };

    appendRealTimeCandle(testSym, '1d', testBar);
    const readBack = readCachedCandles(testSym, '1d');
    assert.ok(readBack !== null);
    assert.strictEqual(readBack.symbol, 'TEST_ACC');
    assert.ok(readBack.candles.some((c) => c.timestamp === testBar.timestamp));
  });
});
