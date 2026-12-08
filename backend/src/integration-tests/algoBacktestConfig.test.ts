import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStrategyFromAlgoParams,
  computeDateRangeFromPreset,
  createDefaultAlgoBacktestParams,
  deriveRangeFromDates,
  filterCandlesByDateRange,
} from './algoBacktestConfig';
import { parseStrategyPromptFallback } from './strategyPromptParser';
import { generateSimulationTimeline } from './backtestEngine';
import { Candle } from '../types/trading';

describe('AlgoTest-Style Backtest Parameters & Prompt Synthesis', () => {
  it('populates complete backtestConfig for multi-leg strangle prompt with triggers and loop', () => {
    const prompt =
      'Sell INR 25 options of CE and PE both of current +1 expiry of Nifty 50 in 10 lots and adjust when any option price increases to 30 square off every trades and then reenter again with the same rule and continue repeating the same.';
    const strat = parseStrategyPromptFallback(prompt);

    assert.ok(strat.backtestConfig, 'backtestConfig must be populated from prompt');
    assert.equal(strat.backtestConfig.segmentTab, 'INDEX_FNO');
    assert.equal(strat.backtestConfig.strategyMode, 'Intraday');
    assert.equal(strat.backtestConfig.overallMomentum.enabled, true);
    assert.equal(strat.backtestConfig.overallMomentum.type, 'ANY_LEG_PRICE');
    assert.equal(strat.backtestConfig.overallMomentum.value, 30);
    assert.equal(strat.backtestConfig.overallReentryOnSl.enabled, true);
    assert.equal(strat.backtestConfig.overallReentryOnSl.maxCount, 99);
    assert.equal(strat.multiLegs?.length, 2);
    assert.equal(strat.entryRules.length, 0);
  });

  it('populates backtestConfig for directional prompt with trailing lock profit & positional swing', () => {
    const lockPrompt =
      'Buy BANKNIFTY ATM PE on 15m candle when price breaks below Supertrend and RSI below 45 in 4 lots. If profit reaches 5000 lock 2000.';
    const bankStrat = parseStrategyPromptFallback(lockPrompt);
    assert.equal(bankStrat.symbol, 'BANKNIFTY');
    assert.equal(bankStrat.backtestConfig?.trailingOptions.enabled, true);
    assert.equal(bankStrat.backtestConfig?.trailingOptions.ifProfitReaches, 5000);
    assert.equal(bankStrat.backtestConfig?.trailingOptions.lockProfit, 2000);
    assert.equal(bankStrat.multiLegs?.[0]?.optionType, 'PE');
    assert.equal(bankStrat.multiLegs?.[0]?.lots, 4);

    const swingPrompt =
      'Positional buy Reliance in Cash CNC when daily price is above 200 EMA and RSI above 55. Stop loss 2.5%, Target 8%.';
    const relStrat = parseStrategyPromptFallback(swingPrompt);
    assert.equal(relStrat.symbol, 'RELIANCE');
    assert.equal(relStrat.segment, 'EQUITY');
    assert.equal(relStrat.backtestConfig?.segmentTab, 'STOCKS_CASH_FNO');
    assert.equal(relStrat.backtestConfig?.strategyMode, 'Positional');
  });

  it('filters candle arrays strictly within user Start Date and End Date', () => {
    const candles: Candle[] = [
      { time: '2026-01-01', timestamp: Date.parse('2026-01-01T09:15:00Z'), open: 100, high: 102, low: 99, close: 101, volume: 1000 },
      { time: '2026-02-01', timestamp: Date.parse('2026-02-01T09:15:00Z'), open: 101, high: 103, low: 100, close: 102, volume: 1000 },
      { time: '2026-03-01', timestamp: Date.parse('2026-03-01T09:15:00Z'), open: 102, high: 104, low: 101, close: 103, volume: 1000 },
      { time: '2026-04-01', timestamp: Date.parse('2026-04-01T09:15:00Z'), open: 103, high: 105, low: 102, close: 104, volume: 1000 },
    ];

    const filtered = filterCandlesByDateRange(candles, '2026-02-01', '2026-03-15');
    assert.equal(filtered.length, 2);
    assert.equal(filtered[0].time, '2026-02-01');
    assert.equal(filtered[1].time, '2026-03-01');
  });

  it('derives optimal data broker fetch range from Start/End dates and timeframe', () => {
    const oneYear = deriveRangeFromDates('2025-11-15', '2026-11-15', '1d');
    assert.ok(['1y', '2y', '3y', '5y'].includes(oneYear));

    const intraday = deriveRangeFromDates('2026-11-01', '2026-11-15', '15m');
    assert.ok(['1d', '5d', '1wk', '1mo', '2mo'].includes(intraday));

    const preset = computeDateRangeFromPreset('3M', new Date('2026-11-15T00:00:00Z'));
    assert.equal(preset.endDate, '2026-11-15');
    assert.equal(preset.rangeToken, '3mo');
  });

  it('reconstructs executable strategy from edited AlgoBacktestParams and runs date-filtered simulation', () => {
    const base = parseStrategyPromptFallback(
      'Sell INR 25 options of CE and PE both of current +1 expiry of Nifty 50 in 10 lots and adjust when any option price increases to 30 square off every trades and then reenter again with the same rule and continue repeating the same.'
    );
    const params = createDefaultAlgoBacktestParams(base);
    params.startDate = '2026-01-10';
    params.endDate = '2026-03-20';
    params.overallStopLoss = { enabled: true, type: 'MAX_AMOUNT', value: 4500 };

    const built = buildStrategyFromAlgoParams({
      name: base.name,
      description: base.description,
      symbol: 'NIFTY',
      segment: 'FNO',
      timeframe: '1D',
      strategyType: 'MULTI_LEG_OPTIONS',
      params,
      legs: base.multiLegs || [],
      indicators: base.indicators,
      entryRules: base.entryRules,
      exitRules: base.exitRules,
    });

    assert.equal(built.backtestConfig?.overallStopLoss.value, 4500);
    assert.equal(built.multiLegs?.[0]?.quantity, 650);

    const exactLeg = { ...base.multiLegs![0], strikeSelection: 'POINTS_OFFSET' as const, strikePrice: 24800 };
    const exactStrikeBuilt = buildStrategyFromAlgoParams({
      name: base.name,
      description: base.description,
      symbol: 'NIFTY',
      segment: 'FNO',
      timeframe: '1m',
      strategyType: 'MULTI_LEG_OPTIONS',
      params,
      legs: [exactLeg],
      indicators: base.indicators,
      entryRules: base.entryRules,
      exitRules: base.exitRules,
    });
    assert.equal(exactStrikeBuilt.multiLegs?.[0]?.strikeSelection, 'POINTS_OFFSET');
    assert.equal(exactStrikeBuilt.multiLegs?.[0]?.strikePrice, 24800);

    const syntheticCandles: Candle[] = Array.from({ length: 90 }, (_, i) => {
      const ts = Date.parse('2026-01-01T09:15:00Z') + i * 86400000;
      const basePx = 24800 + Math.sin(i / 4) * 180;
      return {
        time: new Date(ts).toISOString().split('T')[0],
        timestamp: ts,
        open: basePx,
        high: basePx + 45,
        low: basePx - 45,
        close: basePx + 10,
        volume: 150000,
      };
    });

    const sim = generateSimulationTimeline(built, syntheticCandles, {
      startDate: '2026-01-10',
      endDate: '2026-03-20',
      allowSyntheticFnoFixtures: true,
    });

    assert.ok(sim.ticks.length >= 60 && sim.ticks.length <= 75, 'Should only evaluate filtered window bars');
    assert.ok(sim.metrics.totalTrades > 0, 'Should execute multi-leg trades inside window');
  });
});
