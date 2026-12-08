import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle, PaperBot, Strategy, StrategyOptionLeg } from '../types/trading';
import { advancePaperBotOnSampleCandles } from './paperTradingWorker';

const start = Date.parse('2026-01-05T03:45:00Z');
function candle(close: number, minute: number): Candle {
  return { time: `2026-01-05 09:${String(15 + minute).padStart(2, '0')}`, timestamp: start + minute * 60_000,
    open: close, high: close + 0.5, low: close - 0.5, close, volume: 0 };
}

const strategy: Strategy = {
  id: 's1', name: 'Worker EMA', description: '', segment: 'EQUITY', symbol: 'RELIANCE', timeframe: '1m',
  productType: 'MIS', strategyType: 'INDICATOR_CROSSOVER', indicators: [{ type: 'EMA', period: 2 }, { type: 'EMA', period: 3 }],
  entryRules: [{ id: 'entry', indicatorA: 'EMA_2', operator: 'CROSSES_ABOVE', indicatorB: 'EMA_3' }],
  exitRules: [], stopLossPercent: 2, targetPercent: 4, equityShares: 10, createdAt: '2026-01-01T00:00:00Z',
};

function bot(overrides: Partial<PaperBot> = {}): PaperBot {
  return {
    id: 'b1', strategyId: 's1', strategyName: 'Worker EMA', userId: 'u1', userName: 'Test', segment: 'EQUITY',
    symbol: 'RELIANCE', contractDisplay: 'RELIANCE', status: 'active', executionMode: 'PAPER', allocatedCapital: 100_000,
    currentPnl: 0, currentPnlPercent: 0, tradesCount: 0, winCount: 0,
    createdAt: new Date(start + 2.5 * 60_000).toISOString(), controlUpdatedAt: start + 2.5 * 60_000,
    ...overrides,
  };
}

const assumptions = { slippagePercent: 0, bidAskSpreadPercent: 0, brokeragePerOrder: 0 };

test('paper worker seeds from historical bars and processes only newer completed samples', () => {
  const historical = [candle(100, 0), candle(100, 1), candle(100, 2)];
  const samples = [candle(102, 2), candle(103, 3)];
  const result = advancePaperBotOnSampleCandles({ bot: bot(), strategy, historicalCandles: historical, sampledCandles: samples, assumptions });
  assert.equal(result.processedCandles, 1);
  assert.equal(result.bot.lastProcessedCandleAt, start + 3 * 60_000);
  assert.ok((result.bot.runtimeUpdatedAt || 0) > start + 3 * 60_000);
  assert.equal(result.bot.activePosition?.entryPrice, 103);
  assert.equal(result.trades.length, 0);
});

test('paper worker resumes from its persisted runtime timestamp without duplicating entries', () => {
  const first = advancePaperBotOnSampleCandles({
    bot: bot(), strategy, historicalCandles: [candle(100, 0), candle(100, 1), candle(100, 2)],
    sampledCandles: [candle(103, 3)], assumptions,
  });
  const second = advancePaperBotOnSampleCandles({
    bot: first.bot, strategy, historicalCandles: [candle(100, 0), candle(100, 1), candle(100, 2)],
    sampledCandles: [candle(103, 3), candle(102, 4)], assumptions,
  });
  assert.equal(first.processedCandles, 1);
  assert.equal(second.processedCandles, 1);
  assert.equal(second.bot.activePosition?.entryTime, '05/01/2026 09:18:00 IST');
  assert.equal(second.bot.tradesCount, 0);
});

test('F&O paper worker pauses instead of skipping accumulated bars without historical option quotes', () => {
  const fnoLeg: StrategyOptionLeg = { id: 'ce', action: 'BUY', optionType: 'CE', expiryType: 'CURRENT_WEEKLY',
    strikeSelection: 'ATM', lots: 1, lotSize: 65, quantity: 65 };
  const fnoStrategy = { ...strategy, segment: 'FNO' as const, symbol: 'NIFTY', multiLegs: [fnoLeg] };
  const fnoBot = bot({ segment: 'FNO', symbol: 'NIFTY', lastProcessedCandleAt: start + 2 * 60_000 });
  const result = advancePaperBotOnSampleCandles({
    bot: fnoBot, strategy: fnoStrategy, historicalCandles: [],
    sampledCandles: [candle(101, 3), candle(102, 4)], assumptions,
    optionMarket: { spot: 25000, contracts: [], chains: [], now: start + 5 * 60_000 },
  });
  assert.equal(result.processedCandles, 0);
  assert.equal(result.trades.length, 0);
  assert.equal(result.bot.status, 'paused');
  assert.equal(result.bot.lastProcessedCandleAt, fnoBot.lastProcessedCandleAt);
  assert.match(result.bot.orderSequenceLog?.at(-1) || '', /exact historical option fills are unavailable/);
});

test('paper worker refuses unsupported timeframe instead of silently running on the wrong bars', () => {
  assert.throws(() => advancePaperBotOnSampleCandles({
    bot: bot(), strategy: { ...strategy, timeframe: '1h' }, historicalCandles: [], sampledCandles: [], assumptions,
  }), /does not support the 1h timeframe/);
});

