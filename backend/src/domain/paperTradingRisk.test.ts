import test from 'node:test';
import assert from 'node:assert/strict';
import type { ExecutedTrade, PaperBot, Strategy } from '../types/trading';
import { applyPaperDailyLossLimit, calculatePaperDailyRisk } from './paperTradingRisk';

const now = Date.parse('2026-11-21T10:00:00Z'); // 15:30 IST
const strategy: Strategy = {
  id: 's1', name: 'Risk test', description: '', segment: 'EQUITY', symbol: 'RELIANCE', timeframe: '1m',
  productType: 'MIS', indicators: [], entryRules: [], exitRules: [], stopLossPercent: 0, targetPercent: 0,
  createdAt: '2026-11-21T00:00:00Z',
};
const bot: PaperBot = {
  id: 'b1', strategyId: 's1', strategyName: 'Risk test', userId: 'u1', userName: 'Test', segment: 'EQUITY',
  symbol: 'RELIANCE', contractDisplay: 'RELIANCE', status: 'active', executionMode: 'PAPER', allocatedCapital: 10_000,
  currentPnl: 0, currentPnlPercent: 0, tradesCount: 0, winCount: 0, createdAt: '2026-11-21T09:00:00Z',
  activePosition: { side: 'BUY', entryPrice: 100, currentPrice: 99, quantity: 10, stopLoss: 0, target: 0, entryTime: '21/11/2026 09:15:00 IST' },
};
function trade(exitTime: string, netPnl: number): ExecutedTrade {
  return {
    id: exitTime, botId: 'b1', strategyName: 'Risk test', segment: 'EQUITY', symbol: 'RELIANCE',
    contractDisplay: 'RELIANCE', side: 'BUY', entryPrice: 100, exitPrice: 100, quantity: 1,
    grossPnl: netPnl, brokerageAndTaxes: 0, netPnl, entryTime: exitTime, exitTime, status: 'SQUARED_OFF',
  };
}

test('paper daily risk groups realized P&L by IST date and includes estimated net open P&L', () => {
  const result = calculatePaperDailyRisk({
    bots: [bot],
    tradeHistory: [trade('20/11/2026 15:00:00 IST', -500), trade('21/11/2026 09:30:00 IST', -250)],
    strategies: [strategy], quotes: new Map([['RELIANCE', 90]]), now,
    assumptions: { slippagePercent: 0, bidAskSpreadPercent: 0, brokeragePerOrder: 0 },
  });
  assert.equal(result.date, '2026-11-21');
  assert.equal(result.realizedNetPnl, -250);
  assert.ok(result.openNetPnl < -100);
  assert.equal(result.netPnl, Number((result.realizedNetPnl + result.openNetPnl).toFixed(2)));
  assert.deepEqual(result.openPositionsWithoutFreshQuote, []);
});

test('paper daily risk identifies stale-mark positions when quotes are missing', () => {
  const result = calculatePaperDailyRisk({
    bots: [bot], tradeHistory: [], strategies: [strategy], quotes: new Map(), now,
    assumptions: { slippagePercent: 0, bidAskSpreadPercent: 0, brokeragePerOrder: 0 },
  });
  assert.deepEqual(result.openPositionsWithoutFreshQuote, ['RELIANCE']);
  assert.ok(result.openNetPnl < 0);
});

test('daily loss enforcement pauses every active paper bot and squares off positions at a verified quote', () => {
  const idleBot: PaperBot = { ...bot, id: 'b2', activePosition: undefined };
  const result = applyPaperDailyLossLimit({
    bots: [bot, idleBot], tradeHistory: [trade('21/11/2026 09:30:00 IST', -250)], strategies: [strategy],
    quotes: new Map([['RELIANCE', 90]]), now, limitINR: 300,
    assumptions: { slippagePercent: 0, bidAskSpreadPercent: 0, brokeragePerOrder: 0 },
  });
  assert.equal(result.breached, true);
  assert.equal(result.changed, true);
  assert.equal(result.bots[0].status, 'paused');
  assert.equal(result.bots[0].activePosition, undefined);
  assert.equal(result.bots[1].status, 'paused');
  assert.equal(result.tradeHistory.length, 2);
  assert.match(result.tradeHistory[1].status, /SQUARED_OFF/);
});

test('daily loss enforcement keeps a position paused when a fresh exit quote is unavailable', () => {
  const result = applyPaperDailyLossLimit({
    bots: [bot], tradeHistory: [trade('21/11/2026 09:30:00 IST', -400)], strategies: [strategy],
    quotes: new Map(), now, limitINR: 300,
    assumptions: { slippagePercent: 0, bidAskSpreadPercent: 0, brokeragePerOrder: 0 },
  });
  assert.equal(result.breached, true);
  assert.equal(result.bots[0].status, 'paused');
  assert.ok(result.bots[0].activePosition);
  assert.match(result.bots[0].orderSequenceLog?.at(-1) || '', /quote is unavailable/);
});

