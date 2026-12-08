import assert from 'node:assert/strict';
import test from 'node:test';
import type { StrategyOptionLeg } from '../types/trading';
import { advanceOptionLegTrailingStop, optionLegStopLoss, optionLegTarget, validateOptionLegRisk } from './optionLegRisk';

const leg = (patch: Partial<StrategyOptionLeg> = {}): StrategyOptionLeg => ({
  id: 'leg', action: 'SELL', optionType: 'CE', expiryType: 'CURRENT_WEEKLY', strikeSelection: 'ATM',
  lots: 1, lotSize: 65, quantity: 65, ...patch,
});

test('shared leg risk resolves action-aware percentage and point stop and target levels', () => {
  assert.equal(optionLegStopLoss(leg({ stopLossType: 'PERCENT', stopLossValue: 20 }), 100), 120);
  assert.equal(optionLegStopLoss(leg({ action: 'BUY', stopLossType: 'POINTS', stopLossValue: 10 }), 100), 90);
  assert.equal(optionLegTarget(leg({ takeProfitType: 'PERCENT', takeProfitValue: 25 }), 100), 75);
  assert.equal(optionLegTarget(leg({ action: 'BUY', takeProfitType: 'POINTS', takeProfitValue: 10 }), 100), 110);
});

test('shared trailing rule uses percent and point triggers and tightens stops without loosening them', () => {
  const short = leg({ trailingSlEnabled: true, trailingSlType: 'PERCENT', trailingSlTrigger: 20,
    trailingSlLockAt: 1, trailingSlStepGain: 10, trailingSlStepTrail: 5 });
  const shortInitial = advanceOptionLegTrailingStop({ leg: short, entryPrice: 100, previousBestPrice: 100,
    previousStopLoss: 0, observedPrice: 75 });
  assert.equal(shortInitial.bestPrice, 75);
  assert.equal(shortInitial.stopLoss, 99);
  const shortStep = advanceOptionLegTrailingStop({ leg: short, entryPrice: 100, previousBestPrice: 75,
    previousStopLoss: 99, observedPrice: 65 });
  assert.equal(shortStep.stopLoss, 94);
  const shortPullback = advanceOptionLegTrailingStop({ leg: short, entryPrice: 100, previousBestPrice: 65,
    previousStopLoss: 94, observedPrice: 70 });
  assert.equal(shortPullback.stopLoss, 94);

  const long = leg({ action: 'BUY', trailingSlEnabled: true, trailingSlType: 'POINTS', trailingSlTrigger: 10,
    trailingSlLockAt: 2, trailingSlStepGain: 5, trailingSlStepTrail: 1 });
  assert.equal(advanceOptionLegTrailingStop({ leg: long, entryPrice: 100, previousBestPrice: 100,
    previousStopLoss: 0, observedPrice: 110 }).stopLoss, 102);
  assert.equal(advanceOptionLegTrailingStop({ leg: long, entryPrice: 100, previousBestPrice: 110,
    previousStopLoss: 102, observedPrice: 116 }).stopLoss, 103);
});

test('shared risk validation rejects enabled trailing stops with incomplete parameters', () => {
  assert.match(validateOptionLegRisk(leg({ trailingSlEnabled: true, trailingSlType: 'PERCENT' })).join(' '), /trigger, lock, and step/);
  assert.deepEqual(validateOptionLegRisk(leg({ trailingSlEnabled: true, trailingSlValue: 5 })), []);
});
