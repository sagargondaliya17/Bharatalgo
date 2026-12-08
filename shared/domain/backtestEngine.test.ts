import { test, describe } from 'node:test';
import assert from 'node:assert';
import { test as nodeTest } from 'node:test';
import {
  calculateEmaSeries,
  calculateRsiSeries,
  calculateSupertrendSeries,
  executeHistoricalBacktest,
  generateSimulationTimeline,
} from './backtestEngine';
import { Candle, Strategy } from '../types/trading';

describe('Historical Backtest Engine Tests', () => {
  test('calculateEmaSeries generates expected length and values', () => {
    const prices = [100, 102, 104, 106, 108, 110, 112, 114, 116, 118];
    const ema = calculateEmaSeries(prices, 3);
    assert.strictEqual(ema.length, prices.length);
    assert(ema[ema.length - 1] > 110, 'EMA should trend up with upward series');
  });

  test('calculateRsiSeries produces values between 0 and 100', () => {
    const prices = Array.from({ length: 30 }, (_, i) => 100 + (i % 2 === 0 ? 2 : -1));
    const rsi = calculateRsiSeries(prices, 14);
    assert.strictEqual(rsi.length, prices.length);
    for (const val of rsi) {
      assert(val >= 0 && val <= 100, `RSI ${val} out of bounds`);
    }
  });

  test('generateSimulationTimeline produces tick stream and metrics for backtesting', () => {
    const candles: Candle[] = [];
    let price = 24000;
    const baseTime = new Date('2021-01-01T09:15:00Z').getTime();

    for (let i = 0; i < 150; i++) {
      const delta = Math.sin(i / 10) * 150 + 10;
      const open = price;
      const close = price + delta;
      const high = Math.max(open, close) + 25;
      const low = Math.min(open, close) - 25;
      price = close;

      candles.push({
        time: new Date(baseTime + i * 86400000).toISOString().split('T')[0],
        timestamp: baseTime + i * 86400000,
        open,
        high,
        low,
        close,
        volume: 100000 + Math.random() * 50000,
      });
    }

    const testStrategy: Strategy = {
      id: 'test-strat',
      name: 'NIFTY 9/21 EMA Trend',
      description: 'Test trend following strategy',
      segment: 'EQUITY',
      symbol: 'NIFTY',
      timeframe: '1D',
      productType: 'CNC',
      indicators: [
        { type: 'EMA', period: 9 },
        { type: 'EMA', period: 21 },
      ],
      entryRules: [
        {
          id: 'e1',
          indicatorA: 'EMA_9',
          operator: 'CROSSES_ABOVE',
          indicatorB: 'EMA_21',
        },
      ],
      exitRules: [
        {
          id: 'x1',
          indicatorA: 'EMA_9',
          operator: 'CROSSES_BELOW',
          indicatorB: 'EMA_21',
        },
      ],
      stopLossPercent: 2.0,
      targetPercent: 5.0,
      equityShares: 25,
      createdAt: new Date().toISOString(),
    };

    const sim = generateSimulationTimeline(testStrategy, candles);
    const instant = generateSimulationTimeline(testStrategy, candles, { includeTicks: false });
    assert.strictEqual(sim.ticks.length, candles.length, 'Simulation should generate tick for every candle');
    assert.deepStrictEqual(instant.metrics, sim.metrics, 'Skipping playback snapshots must preserve all backtest metrics and trades');
    assert.strictEqual(instant.ticks.length, 0, 'Instant-result mode should not allocate playback snapshots');
    assert(sim.totalBars === 150, 'Total bars should match candle count');
    assert(sim.metrics.totalTrades >= 0, 'Metrics total trades should be non-negative');

    const metrics = executeHistoricalBacktest(testStrategy, candles);
    assert.strictEqual(metrics.totalTrades, sim.metrics.totalTrades, 'Wrapper metrics should match simulation metrics');
    assert.strictEqual(metrics.netProfit, sim.metrics.netProfit, 'Net profit should match');
    assert.equal(sim.metrics.equityCurve.at(-1)?.timestamp, candles.at(-1)?.time, 'Equity curve should include the end of the backtest window');
    assert.equal(sim.metrics.equityCurve.at(-1)?.equity, Number((sim.initialCapital + sim.metrics.netProfit).toFixed(2)),
      'Final equity should reconcile to initial capital plus the trade journal net P&L');
    for (const trade of sim.metrics.trades) {
      assert.equal(trade.netPnl, Number((trade.grossPnl - trade.brokerageAndTaxes).toFixed(2)), `Trade ${trade.id} P&L should reconcile after charges`);
    }
  });

  test('simulation results preserve the exact configured starting capital', () => {
    const result = generateSimulationTimeline({
      id: 'capital-test', name: 'Capital test', description: '', segment: 'EQUITY', symbol: 'RELIANCE', timeframe: '1m',
      productType: 'MIS', strategyType: 'INDICATOR_CROSSOVER', indicators: [], entryRules: [], exitRules: [],
      stopLossPercent: 1, targetPercent: 2, equityShares: 1, createdAt: '2026-01-01T00:00:00.000Z',
    }, [], { initialCapital: 275000 });
    assert.equal(result.initialCapital, 275000);
    assert.equal(result.metrics.equityCurve[0].equity, 275000);
  });
});

nodeTest('backtest resolves same-candle stop/target ambiguity conservatively in favor of the stop', () => {
  const start = Date.parse('2026-01-05T03:45:00.000Z');
  const bars: Candle[] = [
    { time: '2026-01-05 09:15', timestamp: start, open: 100, high: 100, low: 100, close: 100, volume: 0 },
    { time: '2026-01-05 09:16', timestamp: start + 60_000, open: 100, high: 100, low: 100, close: 100, volume: 0 },
    { time: '2026-01-05 09:17', timestamp: start + 120_000, open: 100, high: 105, low: 97, close: 101, volume: 0 },
    { time: '2026-01-05 09:18', timestamp: start + 180_000, open: 101, high: 102, low: 100, close: 101, volume: 0 },
  ];
  const strategy: Strategy = {
    id: 'collision-test', name: 'Collision test', description: '', segment: 'EQUITY', symbol: 'RELIANCE',
    timeframe: '1m', strategyType: 'TIME_BASED', productType: 'MIS', indicators: [], entryRules: [], exitRules: [],
    stopLossPercent: 2, targetPercent: 4, equityShares: 1,
    promptMeta: { entryTime: '09:16', exitTime: '15:15', timeZone: 'Asia/Kolkata' },
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const result = generateSimulationTimeline(strategy, bars, { slippagePercent: 0, brokeragePerOrder: 0 });
  assert.equal(result.metrics.trades.length, 1);
  assert.equal(result.metrics.trades[0].status, 'SL_HIT');
  assert.equal(result.metrics.trades[0].exitPrice, 98);
  assert.equal(result.executionAssumptions.sameBarStopTargetPolicy, 'STOP_LOSS_FIRST');

  const shortResult = generateSimulationTimeline({
    ...strategy,
    id: 'collision-short-test', strategyType: 'INDICATOR_CROSSOVER',
    entryRules: [{ id: 'short', indicatorA: 'PRICE', operator: 'LESS_THAN', indicatorB: 'VALUE', thresholdValue: 101 }],
  }, [
    bars[0], bars[1],
    { ...bars[2], high: 103, low: 95, close: 99 },
    bars[3],
  ], { slippagePercent: 0, brokeragePerOrder: 0 });
  assert.equal(shortResult.metrics.trades.length, 1);
  assert.equal(shortResult.metrics.trades[0].status, 'SL_HIT');
  assert.equal(shortResult.metrics.trades[0].exitPrice, 102);

  const orbBase: Strategy = {
    ...strategy,
    id: 'collision-orb', strategyType: 'ORB_BREAKOUT',
    orbConfig: {
      enabled: true, rangeStartTime: '09:15', rangeEndTime: '09:16', referenceCandleTimeframe: '5m',
      breakoutType: 'HIGH_LOW_BREAKOUT', upperBreakoutAction: 'BUY_CE', lowerBreakdownAction: 'BUY_PE',
      strikeOffset: 'ATM', lots: 1, sameDaySquareOff: true, squareOffTime: '15:15',
    },
  };
  const orbLong = generateSimulationTimeline(orbBase, [
    { ...bars[0], high: 100, low: 99 },
    { ...bars[1], high: 101, low: 99, close: 101 },
    { ...bars[2], high: 107, low: 97, close: 100 },
    bars[3],
  ], { slippagePercent: 0, brokeragePerOrder: 0 });
  assert.equal(orbLong.metrics.trades[0].status, 'SL_HIT');
  assert.equal(orbLong.metrics.trades[0].exitPrice, 98.98);

  const orbShort = generateSimulationTimeline(orbBase, [
    { ...bars[0], high: 101, low: 100 },
    { ...bars[1], high: 100, low: 99, close: 99 },
    { ...bars[2], high: 103, low: 94, close: 100 },
    bars[3],
  ], { slippagePercent: 0, brokeragePerOrder: 0 });
  assert.equal(orbShort.metrics.trades[0].status, 'SL_HIT');
  assert.equal(orbShort.metrics.trades[0].exitPrice, 100.98);
});

