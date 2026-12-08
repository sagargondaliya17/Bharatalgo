import { test, describe } from 'node:test';
import assert from 'node:assert';
import {
  normalCdf,
  calculateBlackScholes,
  calculateMultiLegPayoff,
  runMonteCarloSimulation,
  computeFrictionDecomposition,
  classifyMarketRegime,
  OptionLeg
} from './quantAnalytics';

describe('Quantitative Analytics Suite Tests', () => {
  test('normalCdf computes valid probabilities', () => {
    assert.strictEqual(Math.round(normalCdf(0) * 100) / 100, 0.5);
    assert.ok(normalCdf(1.96) > 0.974 && normalCdf(1.96) < 0.976);
    assert.ok(normalCdf(-1.96) > 0.024 && normalCdf(-1.96) < 0.026);
  });

  test('calculateBlackScholes outputs realistic Call and Put prices and Greeks', () => {
    const spot = 24800;
    const strike = 24800;
    const daysToExpiry = 4;
    const iv = 0.14; // 14%
    const callResult = calculateBlackScholes(spot, strike, daysToExpiry, iv, 0.065, true);
    const putResult = calculateBlackScholes(spot, strike, daysToExpiry, iv, 0.065, false);

    assert.ok(callResult.price > 50 && callResult.price < 400);
    assert.ok(putResult.price > 50 && putResult.price < 400);
    assert.ok(callResult.delta > 0.45 && callResult.delta < 0.58);
    assert.ok(putResult.delta < -0.42 && putResult.delta > -0.55);
    assert.ok(callResult.gamma > 0);
    assert.ok(callResult.theta < 0); // Option decay is negative
    assert.ok(callResult.vega > 0);
  });

  test('calculateMultiLegPayoff correctly calculates Straddle payoff', () => {
    const legs: OptionLeg[] = [
      { id: '1', type: 'CE', action: 'SELL', strike: 24800, premium: 140, lotSize: 25, numLots: 2, iv: 14 },
      { id: '2', type: 'PE', action: 'SELL', strike: 24800, premium: 130, lotSize: 25, numLots: 2, iv: 14 },
    ];
    const payoff = calculateMultiLegPayoff(legs, 24800, 0, 4);

    assert.strictEqual(payoff.points.length, 61);
    // Combined premium collected = (140 + 130) * 50 = 13,500
    assert.strictEqual(payoff.maxProfit, 13500);
    assert.strictEqual(payoff.breakEvens.length, 2);
    // Break-evens around 24800 - 270 = 24530 and 24800 + 270 = 25070
    assert.ok(payoff.breakEvens[0] < 24600 && payoff.breakEvens[0] > 24450);
    assert.ok(payoff.breakEvens[1] > 25000 && payoff.breakEvens[1] < 25150);
  });

  test('runMonteCarloSimulation produces valid VaR and percentile bounds', () => {
    const result = runMonteCarloSimulation({
      initialCapital: 100000,
      numSimulations: 200,
      tradingDays: 15,
      winRate: 0.60,
      avgWinPercent: 2.0,
      avgLossPercent: 1.0,
      tradesPerDay: 2,
    });

    assert.strictEqual(result.percentileCurves.length, 16);
    const endPoint = result.percentileCurves[15];
    assert.ok(endPoint.p95 >= endPoint.p75);
    assert.ok(endPoint.p75 >= endPoint.p50);
    assert.ok(endPoint.p50 >= endPoint.p25);
    assert.ok(endPoint.p25 >= endPoint.p5);
    assert.ok(result.horizonVaR95 >= 0);
    assert.ok(result.cVaR95 >= result.horizonVaR95);
  });

  test('computeFrictionDecomposition decomposes Indian regulatory charges', () => {
    const friction = computeFrictionDecomposition(10000, 2000000, 10, 20);
    assert.ok(friction.totalFrictions > 0);
    assert.ok(friction.stt > 0);
    assert.ok(friction.brokerage > 0);
    assert.ok(friction.gst > 0);
    assert.ok(friction.sebiTurnover > 0);
    assert.ok(friction.netPnl < 10000);
    assert.ok(friction.dragPercentageOnGross > 0);
  });

  test('classifyMarketRegime returns structured assessment', () => {
    const niftyRegime = classifyMarketRegime('NIFTY');
    assert.strictEqual(niftyRegime.symbol, 'NIFTY');
    assert.ok(niftyRegime.strategyFit.length > 0);
    assert.ok(niftyRegime.algorithmicDirectives.length > 0);
  });
});
