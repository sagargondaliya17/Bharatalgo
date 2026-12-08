import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateCompletePaperCandles, PaperQuoteCandleBuilder } from './paperQuoteCandleBuilder';

function istTimestamp(hour: number, minute: number): number {
  return Date.UTC(2026, 0, 5, hour, minute) - 330 * 60_000;
}

test('quote builder closes sampled minute bars without filling unobserved minutes', () => {
  const builder = new PaperQuoteCandleBuilder();
  assert.equal(builder.addSample({ symbol: 'RELIANCE', price: 100, timestamp: istTimestamp(9, 15) + 5_000 }), null);
  assert.equal(builder.addSample({ symbol: 'RELIANCE', price: 103, timestamp: istTimestamp(9, 15) + 35_000 }), null);
  const closed = builder.addSample({ symbol: 'RELIANCE', price: 101, timestamp: istTimestamp(9, 16) + 1_000 });
  assert.deepEqual(closed, {
    symbol: 'RELIANCE', timestamp: istTimestamp(9, 15), time: '2026-01-05 09:15',
    open: 100, high: 103, low: 100, close: 103, volume: 0,
  });
  builder.addSample({ symbol: 'RELIANCE', price: 102, timestamp: istTimestamp(9, 16) + 30_000 });
  const afterGap = builder.addSample({ symbol: 'RELIANCE', price: 99, timestamp: istTimestamp(9, 18) + 1_000 });
  assert.equal(afterGap?.time, '2026-01-05 09:16');
  assert.equal(afterGap?.open, 101);
});

test('quote builder ignores invalid and out-of-order samples', () => {
  const builder = new PaperQuoteCandleBuilder();
  assert.equal(builder.addSample({ symbol: 'RELIANCE', price: 0, timestamp: istTimestamp(9, 15) }), null);
  builder.addSample({ symbol: 'RELIANCE', price: 100, timestamp: istTimestamp(9, 15) + 20_000 });
  builder.addSample({ symbol: 'RELIANCE', price: 101, timestamp: istTimestamp(9, 15) + 40_000 });
  builder.addSample({ symbol: 'RELIANCE', price: 95, timestamp: istTimestamp(9, 14) + 30_000 });
  const closed = builder.addSample({ symbol: 'RELIANCE', price: 101, timestamp: istTimestamp(9, 16) + 1_000 });
  assert.equal(closed?.high, 101);
  assert.equal(closed?.low, 100);
});

test('higher timeframe sample candles require every minute and use NSE session boundaries', () => {
  const bars = Array.from({ length: 10 }, (_, index) => {
    const minute = 15 + index;
    const price = 100 + index;
    return {
      time: `2026-01-05 09:${String(minute).padStart(2, '0')}`,
      timestamp: istTimestamp(9, minute), open: price, high: price + 1,
      low: price - 1, close: price + 0.5, volume: 0,
    };
  });
  const fiveMinute = aggregateCompletePaperCandles(bars, '5m');
  assert.equal(fiveMinute.length, 2);
  assert.equal(fiveMinute[0].time, '2026-01-05 09:15');
  assert.equal(fiveMinute[0].open, 100);
  assert.equal(fiveMinute[0].close, 104.5);
  assert.equal(fiveMinute[1].time, '2026-01-05 09:20');
  const withGap = aggregateCompletePaperCandles(bars.filter((_, index) => index !== 7), '5m');
  assert.equal(withGap.length, 1);
});

