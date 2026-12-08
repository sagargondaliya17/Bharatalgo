import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getNseMarginRates,
  calculateNseSpanMargin
} from './nseSpanMarginCalculator.js';
import type { OptionStrategyLeg } from './optionsAdjustmentEngine.js';

test('getNseMarginRates returns correct exchange rates by underlying symbol', () => {
  const niftyRates = getNseMarginRates('NIFTY');
  assert.equal(niftyRates.spanRate, 0.105);
  assert.equal(niftyRates.exposureRate, 0.02);

  const bnfRates = getNseMarginRates('BANKNIFTY');
  assert.equal(bnfRates.spanRate, 0.125);
  assert.equal(bnfRates.exposureRate, 0.03);

  const stockRates = getNseMarginRates('RELIANCE');
  assert.equal(stockRates.spanRate, 0.175);
  assert.equal(stockRates.exposureRate, 0.035);
});

test('calculateNseSpanMargin for pure option buyers requires only premium debit upfront', () => {
  const longLegs: OptionStrategyLeg[] = [
    {
      id: 'l1',
      name: 'NIFTY 24500 CE',
      action: 'BUY',
      optionType: 'CE',
      strikeOffset: 'ATM',
      strikePrice: 24500,
      lotSize: 25,
      lots: 2,
      entryPrice: 120
    }
  ];

  const result = calculateNseSpanMargin(longLegs, 24500, 'NIFTY');
  assert.equal(result.portfolioSpanMargin, 0);
  assert.equal(result.portfolioExposureMargin, 0);
  assert.equal(result.totalUpfrontMargin, 120 * 25 * 2); // ₹6,000
  assert.equal(result.isNetCredit, false);
});

test('calculateNseSpanMargin for naked short call enforces SPAN plus Exposure margin', () => {
  const shortLeg: OptionStrategyLeg[] = [
    {
      id: 's1',
      name: 'NIFTY 24500 CE',
      action: 'SELL',
      optionType: 'CE',
      strikeOffset: 'ATM',
      strikePrice: 24500,
      lotSize: 25,
      lots: 1,
      entryPrice: 150
    }
  ];

  const result = calculateNseSpanMargin(shortLeg, 24500, 'NIFTY');
  assert.ok(result.portfolioSpanMargin > 50000, 'SPAN margin should exceed ₹50,000');
  assert.ok(result.portfolioExposureMargin > 10000, 'Exposure margin should exceed ₹10,000');
  assert.ok(result.totalUpfrontMargin > 60000, 'Total upfront margin should exceed ₹60,000');
  assert.equal(result.isNetCredit, true);
  assert.equal(result.legs[0].hedgeRole, 'NAKED_SHORT');
});

test('calculateNseSpanMargin for Short Straddle applies non-coincident risk discount', () => {
  const straddleLegs: OptionStrategyLeg[] = [
    {
      id: 's1',
      name: 'NIFTY 24500 CE',
      action: 'SELL',
      optionType: 'CE',
      strikeOffset: 'ATM',
      strikePrice: 24500,
      lotSize: 25,
      lots: 1,
      entryPrice: 150
    },
    {
      id: 's2',
      name: 'NIFTY 24500 PE',
      action: 'SELL',
      optionType: 'PE',
      strikeOffset: 'ATM',
      strikePrice: 24500,
      lotSize: 25,
      lots: 1,
      entryPrice: 140
    }
  ];

  const result = calculateNseSpanMargin(straddleLegs, 24500, 'NIFTY');
  assert.ok(result.hedgingBenefitAmount > 0, 'Straddle should provide margin benefit over 2x naked shorts');
  assert.ok(result.totalUpfrontMargin < result.grossStandaloneMargin, 'Upfront margin should be less than gross standalone');
  assert.ok(result.hedgingBenefitPercent >= 20, 'Straddle margin relief should be at least 20%');
});

test('calculateNseSpanMargin for Iron Condor provides substantial spread margin relief', () => {
  const ironCondorLegs: OptionStrategyLeg[] = [
    {
      id: 's1',
      name: 'Sell 24600 CE',
      action: 'SELL',
      optionType: 'CE',
      strikeOffset: 'OTM1',
      strikePrice: 24600,
      lotSize: 25,
      lots: 2,
      entryPrice: 90
    },
    {
      id: 'b1',
      name: 'Buy 24800 CE (Hedge)',
      action: 'BUY',
      optionType: 'CE',
      strikeOffset: 'OTM3',
      strikePrice: 24800,
      lotSize: 25,
      lots: 2,
      entryPrice: 35
    },
    {
      id: 's2',
      name: 'Sell 24400 PE',
      action: 'SELL',
      optionType: 'PE',
      strikeOffset: 'OTM1',
      strikePrice: 24400,
      lotSize: 25,
      lots: 2,
      entryPrice: 85
    },
    {
      id: 'b2',
      name: 'Buy 24200 PE (Hedge)',
      action: 'BUY',
      optionType: 'PE',
      strikeOffset: 'OTM3',
      strikePrice: 24200,
      lotSize: 25,
      lots: 2,
      entryPrice: 30
    }
  ];

  const result = calculateNseSpanMargin(ironCondorLegs, 24500, 'NIFTY');
  assert.ok(result.hedgingBenefitPercent > 50, 'Iron Condor should achieve >50% margin reduction');
  assert.ok(result.totalUpfrontMargin < 80000, 'Iron Condor upfront margin should be capped under ₹80,000 for 2 lots');
  assert.equal(result.isNetCredit, true);
  assert.equal(result.stressScenarios.length, 4);
});
