import assert from 'node:assert/strict';
import test from 'node:test';
import { isSupportedHistoricalOptionInterval, validateHistoricalOptionBacktestRequest } from './historicalOptionRequest';

const leg = {
  id: 'leg-1', action: 'BUY', optionType: 'CE', expiryType: 'CURRENT_WEEKLY',
  strikeSelection: 'ATM', lots: 1, lotSize: 65, quantity: 65,
} as const;

function request(overrides: Record<string, unknown> = {}) {
  return validateHistoricalOptionBacktestRequest({
    symbol: 'NIFTY', startDate: '2026-11-02', endDate: '2026-11-30', legs: [leg], ...overrides,
  });
}

test('historical option request accepts valid one-month rolling expiry leg input', () => {
  assert.equal(request(), null);
  for (const interval of ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']) assert.equal(isSupportedHistoricalOptionInterval(interval), true);
  for (const interval of ['2m', '3m', '10m', '240m']) assert.equal(isSupportedHistoricalOptionInterval(interval), true,
    'one-minute SQLite candles can be aggregated into requested minute timeframes');
  for (const interval of ['241m', '2h', '3M', '']) assert.equal(isSupportedHistoricalOptionInterval(interval), false);
});

test('historical option request rejects invalid calendar dates and reversed windows', () => {
  assert.match(request({ startDate: '2026-02-29' }) || '', /real calendar dates/);
  assert.match(request({ startDate: '2026-12-01' }) || '', /start date on or before/);
});

test('historical option request accepts premium and signed delta targets and rejects missing or mismatched targets', () => {
  assert.equal(request({ legs: [{ ...leg, strikeSelection: 'PREMIUM_CLOSEST', targetPremium: 35 }] }), null);
  assert.equal(request({ legs: [{ ...leg, strikeSelection: 'DELTA_CLOSEST', targetDelta: 0.3 }] }), null);
  assert.match(request({ legs: [{ ...leg, strikeSelection: 'PREMIUM_CLOSEST' }] }) || '', /positive target premium/);
  assert.match(request({ legs: [{ ...leg, strikeSelection: 'DELTA_CLOSEST', targetDelta: -0.3 }] }) || '', /signed target delta/);
  assert.match(request({ legs: [{ ...leg, optionType: 'PE', strikeSelection: 'DELTA_CLOSEST', targetDelta: 0.3 }] }) || '', /signed target delta/);
});

test('historical option request rejects futures, ambiguous leg IDs, and inconsistent lot quantities', () => {
  assert.match(request({ legs: [{ ...leg, optionType: 'FUT' }] }) || '', /must use CE or PE/);
  assert.match(request({ legs: [leg, { ...leg, optionType: 'PE' }] }) || '', /IDs must be unique/);
  assert.match(request({ legs: [{ ...leg, quantity: 64 }] }) || '', /equal to lots multiplied by lot size/);
});
