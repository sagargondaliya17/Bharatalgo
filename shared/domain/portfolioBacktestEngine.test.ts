import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runPortfolioBacktest, calculateIndianFnoCharges } from './portfolioBacktestEngine.js';
import type { OptionStrategyLeg } from './optionsAdjustmentEngine.js';

describe('Portfolio Backtest Engine & Day Heatmap Suite', () => {
  const shortStraddleLegs: OptionStrategyLeg[] = [
    {
      id: 'leg-ce',
      name: 'NIFTY ATM Short CE',
      action: 'SELL',
      optionType: 'CE',
      strikeOffset: 'ATM',
      strikePrice: 24500,
      lotSize: 25,
      lots: 2,
      entryPrice: 120,
      stopLossPercent: 25,
      takeProfitPercent: 80,
      adjustments: {
        waitAndTradeEnabled: false,
        waitAndTradeType: 'POINTS_DOWN',
        waitAndTradeValue: 10,
        waitTimeoutMinutes: 30,
        trailingSlEnabled: true,
        trailingSlType: 'PERCENT',
        trailingTrigger: 25,
        trailingLockAt: 0,
        trailingStepGain: 10,
        trailingStepTrail: 5,
        reEntryEnabled: false,
        reEntryMode: 'ASAP',
        maxReEntries: 1
      }
    },
    {
      id: 'leg-pe',
      name: 'NIFTY ATM Short PE',
      action: 'SELL',
      optionType: 'PE',
      strikeOffset: 'ATM',
      strikePrice: 24500,
      lotSize: 25,
      lots: 2,
      entryPrice: 115,
      stopLossPercent: 25,
      takeProfitPercent: 80,
      adjustments: {
        waitAndTradeEnabled: false,
        waitAndTradeType: 'POINTS_DOWN',
        waitAndTradeValue: 10,
        waitTimeoutMinutes: 30,
        trailingSlEnabled: true,
        trailingSlType: 'PERCENT',
        trailingTrigger: 25,
        trailingLockAt: 0,
        trailingStepGain: 10,
        trailingStepTrail: 5,
        reEntryEnabled: false,
        reEntryMode: 'ASAP',
        maxReEntries: 1
      }
    }
  ];

  it('calculates accurate Indian F&O transaction charges including GST and STT', () => {
    const charges = calculateIndianFnoCharges(100000, 100000, 4);
    assert.strictEqual(charges.brokerage, 80); // 4 * ₹20
    assert.ok(charges.stt > 0); // STT on sell turnover
    assert.ok(charges.gst > 0); // 18% GST
    assert.ok(charges.totalCharges > 100);
  });

  it('executes portfolio backtest returning complete day-of-week breakdown (Mon-Fri)', () => {
    const result = runPortfolioBacktest(shortStraddleLegs, 500000, 0.5, 60);

    assert.strictEqual(result.dayOfWeekBreakdown.length, 5);
    const dayNames = result.dayOfWeekBreakdown.map((d) => d.dayName);
    assert.deepStrictEqual(dayNames, ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']);

    // Check each day has valid win rate & profit metrics
    result.dayOfWeekBreakdown.forEach((day) => {
      assert.ok(day.tradesCount > 0);
      assert.ok(day.winRate >= 0 && day.winRate <= 100);
      assert.ok(typeof day.totalPnl === 'number');
    });

    // Check monthly matrix is populated
    assert.ok(result.monthlyMatrix.length > 0);
    // Check equity curve has points
    assert.strictEqual(result.equityCurve.length, 60);
    // Check intraday Greeks generated
    assert.strictEqual(result.intradayGreeks.length, 10);
    assert.ok(result.sharpeRatio !== undefined);
  });
});
