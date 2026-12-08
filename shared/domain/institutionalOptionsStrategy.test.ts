import assert from 'node:assert/strict';
import test from 'node:test';
import type { OptionStrategyLeg } from './optionsAdjustmentEngine';
import { buildInstitutionalOptionsStrategy } from './institutionalOptionsStrategy';

const leg = (patch: Partial<OptionStrategyLeg> = {}): OptionStrategyLeg => ({
  id: 'call-short', name: 'Short call', action: 'SELL', optionType: 'CE', strikeOffset: 'ATM', strikePrice: 24500,
  lotSize: 65, lots: 1, entryPrice: 100, stopLossPercent: 25,
  adjustments: { waitAndTradeEnabled: false, waitAndTradeType: 'POINTS_DOWN', waitAndTradeValue: 10, waitTimeoutMinutes: 30,
    trailingSlEnabled: false, trailingSlType: 'PERCENT', trailingTrigger: 25, trailingLockAt: 0, trailingStepGain: 10,
    trailingStepTrail: 5, reEntryEnabled: false, reEntryMode: 'ASAP', maxReEntries: 1 },
  ...patch,
});

test('institutional legs convert to the shared F&O strategy model without using estimated premiums as fills', () => {
  const result = buildInstitutionalOptionsStrategy({ id: 'inst-1', symbol: 'nifty', legs: [leg(), leg({
    id: 'put-long', name: 'Long put', action: 'BUY', optionType: 'PE', strikeOffset: 'DELTA_25', lots: 2,
    stopLossPercent: undefined, takeProfitPercent: 40,
  })], now: '2026-11-23T00:00:00.000Z' });
  assert.deepEqual(result.errors, []);
  assert.equal(result.strategy?.segment, 'FNO');
  assert.equal(result.strategy?.symbol, 'NIFTY');
  assert.equal(result.strategy?.strategyType, 'MULTI_LEG_OPTIONS');
  assert.equal(result.strategy?.multiLegs?.[0].strikeSelection, 'ATM');
  assert.equal(result.strategy?.multiLegs?.[0].quantity, 65);
  assert.equal(result.strategy?.multiLegs?.[0].stopLossType, 'PERCENT');
  assert.equal(result.strategy?.multiLegs?.[0].stopLossValue, 25);
  assert.equal(result.strategy?.multiLegs?.[1].strikeSelection, 'DELTA_CLOSEST');
  assert.equal(result.strategy?.multiLegs?.[1].targetDelta, -0.25);
  assert.equal(result.strategy?.multiLegs?.[1].quantity, 130);
  assert.equal(result.strategy?.multiLegs?.[1].takeProfitType, 'PERCENT');
  assert.equal(result.strategy?.description.includes('estimated builder premiums are not used as fills'), true);
});

test('institutional conversion preserves lock-and-step trailing and rejects unsupported adjustment modes', () => {
  const trailing = buildInstitutionalOptionsStrategy({ id: 'inst-trail', symbol: 'NIFTY', legs: [leg({
    adjustments: { ...leg().adjustments!, trailingSlEnabled: true },
  })] });
  assert.deepEqual(trailing.errors, []);
  assert.equal(trailing.strategy?.multiLegs?.[0].trailingSlEnabled, true);
  assert.equal(trailing.strategy?.multiLegs?.[0].trailingSlType, 'PERCENT');
  assert.equal(trailing.strategy?.multiLegs?.[0].trailingSlTrigger, 25);
  assert.equal(trailing.strategy?.multiLegs?.[0].trailingSlLockAt, 0);
  assert.equal(trailing.strategy?.multiLegs?.[0].trailingSlStepGain, 10);
  assert.equal(trailing.strategy?.multiLegs?.[0].trailingSlStepTrail, 5);

  const result = buildInstitutionalOptionsStrategy({ id: 'inst-2', symbol: 'NIFTY', legs: [leg({
    adjustments: { ...leg().adjustments!, waitAndTradeEnabled: true, reEntryEnabled: true },
  })] });
  assert.equal(result.strategy, undefined);
  assert.match(result.errors.join(' '), /Wait-and-Trade/);
  assert.match(result.errors.join(' '), /per-leg re-entry/);
});

test('institutional conversion rejects invalid quantities and malformed identifiers', () => {
  assert.match(buildInstitutionalOptionsStrategy({ id: 'inst-3', symbol: 'NIFTY', legs: [leg({ lots: 0 })] }).errors.join(' '), /positive whole numbers/);
  assert.match(buildInstitutionalOptionsStrategy({ id: 'bad id', symbol: 'NIFTY', legs: [leg()] }).errors.join(' '), /valid strategy ID/);
});
