import test from 'node:test';
import assert from 'node:assert/strict';
import type { PaperBot, Strategy, StrategyOptionLeg } from '../types/trading';
import { applyPaperKillSwitch } from './paperTradingControls';
import { processPaperOptionStrategySnapshot } from './paperTradingEngine';

const now = Date.parse('2026-11-21T10:00:00Z');
const strategy: Strategy = {
  id: 's1', name: 'Kill switch test', description: '', segment: 'EQUITY', symbol: 'RELIANCE', timeframe: '1m',
  productType: 'MIS', indicators: [], entryRules: [], exitRules: [], stopLossPercent: 0, targetPercent: 0,
  createdAt: '2026-11-21T00:00:00Z',
};
function makeBot(id: string, status: PaperBot['status'], withPosition: boolean, executionMode: PaperBot['executionMode'] = 'PAPER'): PaperBot {
  return {
    id, strategyId: 's1', strategyName: strategy.name, userId: 'u1', userName: 'Test', segment: 'EQUITY',
    symbol: 'RELIANCE', contractDisplay: 'RELIANCE', status, executionMode, allocatedCapital: 10_000,
    currentPnl: 0, currentPnlPercent: 0, tradesCount: 0, winCount: 0, createdAt: '2026-11-21T09:00:00Z',
    activePosition: withPosition
      ? { side: 'BUY', entryPrice: 100, currentPrice: 100, quantity: 10, stopLoss: 0, target: 0, entryTime: '21/11/2026 09:15:00 IST' }
      : undefined,
  };
}

const assumptions = { slippagePercent: 0, bidAskSpreadPercent: 0, brokeragePerOrder: 0 };

test('paper kill switch halts entries and virtually closes only positions with a fresh quote', () => {
  const result = applyPaperKillSwitch({
    bots: [
      makeBot('open', 'active', true),
      { ...makeBot('stale', 'active', true), symbol: 'TCS' },
      makeBot('idle', 'active', false),
      { ...makeBot('unsupported', 'active', true), segment: 'FNO' },
      makeBot('live', 'active', true, 'LIVE_BROKER'),
      makeBot('already-stopped', 'stopped', false),
    ],
    tradeHistory: [], strategies: [strategy], quotes: new Map([['RELIANCE', 110]]), now, assumptions,
  });

  assert.equal(result.stoppedCount, 4);
  assert.equal(result.squaredOffCount, 1);
  assert.equal(result.positionsAwaitingQuote, 1);
  assert.equal(result.positionsUnsupportedForExit, 1);
  assert.equal(result.tradeHistory.length, 1);
  assert.equal(result.bots.find((bot) => bot.id === 'open')?.status, 'stopped');
  assert.equal(result.bots.find((bot) => bot.id === 'open')?.activePosition, undefined);
  assert.equal(result.bots.find((bot) => bot.id === 'idle')?.status, 'stopped');
  assert.equal(result.bots.find((bot) => bot.id === 'unsupported')?.status, 'paused');
  assert.ok(result.bots.find((bot) => bot.id === 'unsupported')?.activePosition);
  assert.equal(result.bots.find((bot) => bot.id === 'live')?.status, 'active');
  assert.equal(result.bots.find((bot) => bot.id === 'already-stopped')?.status, 'stopped');
});

test('paper kill switch keeps an open position paused for exit monitoring without a quote', () => {
  const input = {
    bots: [makeBot('stale', 'active', true)], tradeHistory: [], strategies: [strategy], quotes: new Map<string, number>(), now, assumptions,
  };
  const first = applyPaperKillSwitch(input);
  const paused = first.bots[0];
  assert.equal(paused.status, 'paused');
  assert.ok(paused.activePosition);
  assert.equal(first.positionsAwaitingQuote, 1);
  assert.equal(first.positionsUnsupportedForExit, 0);
  assert.equal(first.squaredOffCount, 0);

  const repeated = applyPaperKillSwitch({ ...input, bots: first.bots });
  assert.equal(repeated.bots[0].orderSequenceLog?.filter((line) => line.includes('remains under exit monitoring')).length, 1);
});

test('paper kill switch closes F&O baskets at a fresh mark and schedules stale baskets for the next fresh chain', () => {
  const leg: StrategyOptionLeg = {
    id: 'ce-short', action: 'SELL', optionType: 'CE', expiryType: 'CURRENT_WEEKLY',
    strikeSelection: 'ATM', lots: 1, lotSize: 65, quantity: 65,
  };
  const fnoStrategy: Strategy = { ...strategy, segment: 'FNO', symbol: 'NIFTY', strategyType: 'MULTI_LEG_OPTIONS', multiLegs: [leg] };
  const position = {
    legId: leg.id, action: 'SELL' as const, optionType: 'CE' as const, expiryFlag: 'W' as const,
    securityId: '123456', exchangeSegment: 'NSE_FNO', tradingSymbol: 'NIFTY26NOV25000CE',
    expiryDate: '2026-11-26', strike: 25000, quantity: 65, entryPrice: 40, currentPrice: 50,
    stopLoss: 0, target: 0, entryTime: '21/11/2026 15:25:00 IST', quoteUpdatedAt: new Date(now).toISOString(),
  };
  const fnoBot: PaperBot = { ...makeBot('basket', 'active', false), segment: 'FNO', symbol: 'NIFTY',
    contractDisplay: position.tradingSymbol, activeOptionPositions: [position] };
  const fresh = applyPaperKillSwitch({
    bots: [fnoBot], tradeHistory: [], strategies: [fnoStrategy], quotes: new Map(), now, assumptions,
  });
  assert.equal(fresh.bots[0].status, 'stopped');
  assert.equal(fresh.bots[0].activeOptionPositions, undefined);
  assert.equal(fresh.tradeHistory[0].optionLegs?.[0].contract, position.tradingSymbol);
  assert.equal(fresh.squaredOffCount, 1);

  const staleBot = { ...fnoBot, activeOptionPositions: [{ ...position, quoteUpdatedAt: new Date(now - 60_000).toISOString() }] };
  const stale = applyPaperKillSwitch({ bots: [staleBot], tradeHistory: [], strategies: [fnoStrategy], quotes: new Map(), now, assumptions });
  const pending = stale.bots[0];
  assert.equal(pending.status, 'paused');
  assert.equal(stale.positionsAwaitingQuote, 1);
  const contracts = [{ underlying: 'NIFTY', securityId: position.securityId, tradingSymbol: position.tradingSymbol,
    expiryDate: position.expiryDate, expiryFlag: 'W' as const, optionType: 'CE' as const, strike: position.strike,
    exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' as const },
  { underlying: 'NIFTY', securityId: '123457', tradingSymbol: 'NIFTY26NOV25050CE', expiryDate: position.expiryDate,
    expiryFlag: 'W' as const, optionType: 'CE' as const, strike: 25050, exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' as const }];
  const completed = processPaperOptionStrategySnapshot({
    bot: pending, strategy: fnoStrategy, candles: [], spot: 25000, contracts, now: now + 10_000,
    chains: [{ expiry: position.expiryDate, updatedAt: new Date(now + 10_000).toISOString(), quotes: [
      { strike: position.strike, optionType: 'CE', securityId: position.securityId, lastPrice: 52, bid: 51.9, ask: 52.1, delta: 0.5 },
    ] }], assumptions,
  });
  assert.equal(completed.bot.status, 'stopped');
  assert.equal(completed.bot.activeOptionPositions, undefined);
  assert.equal(completed.trade?.optionLegs?.[0].contract, position.tradingSymbol);
});
