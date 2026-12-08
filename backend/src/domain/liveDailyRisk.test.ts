import test from 'node:test';
import assert from 'node:assert/strict';
import { assessLiveDailyLoss } from './liveDailyRisk';

test('live daily-loss assessment sums realized and unrealized account positions', () => {
  const result = assessLiveDailyLoss({
    maxDailyLossINR: 5_000,
    positions: [
      { realizedProfit: 1_500, unrealizedProfit: -2_000 },
      { realizedProfit: '-500.25', unrealizedProfit: '-1000.25' },
    ],
  });
  assert.equal(result.verified, true);
  assert.equal(result.realizedPnlINR, 999.75);
  assert.equal(result.unrealizedPnlINR, -3_000.25);
  assert.equal(result.netPnlINR, -2_000.5);
  assert.equal(result.remainingLossINR, 2_999.5);
  assert.equal(result.limitReached, false);
});

test('live daily-loss assessment trips at the exact account limit', () => {
  const result = assessLiveDailyLoss({ maxDailyLossINR: 2_500, positions: [
    { realizedProfit: -1_000, unrealizedProfit: -1_500 },
  ] });
  assert.equal(result.verified, true);
  assert.equal(result.netPnlINR, -2_500);
  assert.equal(result.remainingLossINR, 0);
  assert.equal(result.limitReached, true);
});

test('live daily-loss assessment fails closed on unavailable or incomplete position P&L', () => {
  assert.equal(assessLiveDailyLoss({ maxDailyLossINR: 1_000, positions: null }).verified, false);
  assert.equal(assessLiveDailyLoss({ maxDailyLossINR: 1_000, positions: [{ realizedProfit: 0 }] }).verified, false);
  assert.equal(assessLiveDailyLoss({ maxDailyLossINR: -1, positions: [] }).verified, false);
  assert.equal(assessLiveDailyLoss({ maxDailyLossINR: 0, positions: 'unavailable' }).verified, true);
});
