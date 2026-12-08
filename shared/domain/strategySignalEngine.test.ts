import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle, Strategy } from '../types/trading';
import { buildStrategySignalSeries, evaluateStrategyEntrySignal, evaluateStrategyExitSignal, validateStrategyConditions } from './strategySignalEngine';
import { generateSimulationTimeline } from './backtestEngine';

function candlesFrom(closes: number[]): Candle[] {
  const base = Date.parse('2026-01-05T03:45:00Z');
  return closes.map((close, index) => ({
    time: new Date(base + index * 60_000).toISOString().slice(0, 16).replace('T', ' '),
    timestamp: base + index * 60_000,
    open: close,
    high: close + 0.5,
    low: close - 0.5,
    close,
    volume: 100 + index,
  }));
}

function strategy(overrides: Partial<Strategy> = {}): Strategy {
  return {
    id: 'signal-test', name: 'Signal test', description: '', segment: 'EQUITY', symbol: 'RELIANCE',
    timeframe: '1m', productType: 'MIS', strategyType: 'INDICATOR_CROSSOVER', indicators: [],
    entryRules: [], exitRules: [], stopLossPercent: 2, targetPercent: 4, equityShares: 1,
    createdAt: '2026-01-01T00:00:00.000Z', ...overrides,
  };
}

test('configured EMA crossover rules produce the shared directional signal and exit', () => {
  const candles = candlesFrom([10, 10, 10, 12, 14, 10, 8]);
  const current = strategy({
    indicators: [{ type: 'EMA', period: 2 }, { type: 'EMA', period: 3 }],
    entryRules: [{ id: 'entry', indicatorA: 'EMA_2', operator: 'CROSSES_ABOVE', indicatorB: 'EMA_3' }],
    exitRules: [{ id: 'exit', indicatorA: 'EMA_2', operator: 'CROSSES_BELOW', indicatorB: 'EMA_3' }],
  });
  const series = buildStrategySignalSeries(current, candles);
  assert.deepEqual(evaluateStrategyEntrySignal(current, candles, 3, series), { side: 'BUY', ruleIds: ['entry'], ambiguous: false });
  assert.equal(evaluateStrategyExitSignal(current, 5, series), true);
  assert.deepEqual(validateStrategyConditions(current), []);
});

test('threshold conditions use the configured period and numeric VALUE field', () => {
  const candles = candlesFrom([100, 101, 102, 103]);
  const current = strategy({
    indicators: [{ type: 'RSI', period: 2 }],
    entryRules: [{ id: 'rsi', indicatorA: 'RSI_2', operator: 'GREATER_THAN', indicatorB: 'VALUE', thresholdValue: 55 }],
  });
  const series = buildStrategySignalSeries(current, candles);
  assert.equal(evaluateStrategyEntrySignal(current, candles, 2, series)?.side, 'BUY');
  assert.deepEqual(validateStrategyConditions(current), []);
});

test('time exit conditions compare candle time in India Standard Time', () => {
  const candles = candlesFrom([100, 101]);
  candles[0] = { ...candles[0], timestamp: Date.parse('2026-01-05T09:44:00Z') };
  candles[1] = { ...candles[1], timestamp: Date.parse('2026-01-05T09:46:00Z') };
  const current = strategy({ exitRules: [{ id: 'time-exit', indicatorA: 'TIME', operator: 'GREATER_THAN', indicatorB: '15:15' }] });
  const series = buildStrategySignalSeries(current, candles);
  assert.equal(evaluateStrategyExitSignal(current, 1, series), true);
  assert.deepEqual(validateStrategyConditions(current), []);
});

test('opposing simultaneous entry rules are marked ambiguous and unsupported indicators fail validation', () => {
  const candles = candlesFrom([10, 10, 12, 10]);
  const opposing = strategy({ entryRules: [
    { id: 'above', indicatorA: 'PRICE', operator: 'GREATER_THAN', indicatorB: 'VALUE', thresholdValue: 9 },
    { id: 'below', indicatorA: 'PRICE', operator: 'LESS_THAN', indicatorB: 'VALUE', thresholdValue: 13 },
  ] });
  const series = buildStrategySignalSeries(opposing, candles);
  assert.equal(evaluateStrategyEntrySignal(opposing, candles, 2, series)?.ambiguous, true);
  const unsupported = strategy({ entryRules: [{ id: 'bad', indicatorA: 'FUTURE_UNKNOWN', operator: 'CROSSES_ABOVE', indicatorB: 'VALUE', thresholdValue: 1 }] });
  assert.match(validateStrategyConditions(unsupported)[0], /unsupported left indicator/);
});

test('entry AND/OR combinations apply to multi-leg strategies instead of bypassing configured conditions', () => {
  const candles = candlesFrom([100, 100, 101]);
  const current = strategy({
    segment: 'FNO', strategyType: 'MULTI_LEG_OPTIONS',
    multiLegs: [{ id: 'ce', action: 'SELL', optionType: 'CE', expiryType: 'CURRENT_WEEKLY', strikeSelection: 'ATM', lots: 1, lotSize: 25, quantity: 25 }],
    entryRules: [
      { id: 'price', indicatorA: 'PRICE', operator: 'GREATER_THAN', indicatorB: 'VALUE', thresholdValue: 100 },
      { id: 'volume', indicatorA: 'VOLUME', operator: 'GREATER_THAN', indicatorB: 'VALUE', thresholdValue: 1_000 },
    ],
    entryRuleLogic: 'AND',
  });
  const series = buildStrategySignalSeries(current, candles);
  assert.equal(evaluateStrategyEntrySignal(current, candles, 2, series), null);
  const anyRule = { ...current, entryRuleLogic: 'OR' as const };
  assert.deepEqual(evaluateStrategyEntrySignal(anyRule, candles, 2, series), { side: 'BUY', ruleIds: ['price'], ambiguous: false });
});

test('exit conditions support configured AND and OR combinations', () => {
  const candles = candlesFrom([100, 100, 101]);
  const current = strategy({ exitRules: [
    { id: 'price', indicatorA: 'PRICE', operator: 'GREATER_THAN', indicatorB: 'VALUE', thresholdValue: 100 },
    { id: 'volume', indicatorA: 'VOLUME', operator: 'GREATER_THAN', indicatorB: 'VALUE', thresholdValue: 1_000 },
  ], exitRuleLogic: 'AND' });
  const series = buildStrategySignalSeries(current, candles);
  assert.equal(evaluateStrategyExitSignal(current, 2, series), false);
  assert.equal(evaluateStrategyExitSignal({ ...current, exitRuleLogic: 'OR' }, 2, series), true);
});

test('an equity strategy without rules no longer receives synthetic periodic entries', () => {
  const candles = candlesFrom(Array.from({ length: 30 }, (_, index) => 100 + index));
  const result = generateSimulationTimeline(strategy(), candles, { slippagePercent: 0, brokeragePerOrder: 0 });
  assert.equal(result.metrics.totalTrades, 0);
});
