import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePaperPositionExit, mergePaperRuntimeState, normalizePaperTradingPayload } from './paperTradingState';
import type { AuthUser } from './authService';

const user: AuthUser = { id: 'usr_a', name: 'Paper User', email: 'paper@example.test', role: 'trader', tier: 'free' };
const bot = {
  id: 'bot-1', strategyId: 'strategy-1', strategyName: 'NIFTY paper', userId: 'usr_other', userName: 'Other User',
  segment: 'FNO', symbol: 'NIFTY', contractDisplay: 'NIFTY CE', status: 'active', executionMode: 'PAPER',
  executionBroker: 'dhan', liveConditions: { maxDailyLoss: 1 }, allocatedCapital: 10000, requiredMargin: 5000,
  currentPnl: 0, currentPnlPercent: 0, tradesCount: 0, winCount: 0,
  activePosition: { side: 'BUY', entryPrice: 100, currentPrice: 100, quantity: 65, stopLoss: 90, target: 120, entryTime: '2026-11-21 09:15 IST' },
  createdAt: '2026-11-21T03:45:00.000Z',
};

test('paper risk exit evaluator handles buy and sell stops and targets', () => {
  assert.equal(evaluatePaperPositionExit({ side: 'BUY', stopLoss: 90, target: 120 }, 89), 'SL_HIT');
  assert.equal(evaluatePaperPositionExit({ side: 'BUY', stopLoss: 90, target: 120 }, 121), 'TARGET_HIT');
  assert.equal(evaluatePaperPositionExit({ side: 'SELL', stopLoss: 110, target: 80 }, 111), 'SL_HIT');
  assert.equal(evaluatePaperPositionExit({ side: 'SELL', stopLoss: 110, target: 80 }, 79), 'TARGET_HIT');
  assert.equal(evaluatePaperPositionExit({ side: 'BUY', stopLoss: 90, target: 120 }, 100), null);
  assert.equal(evaluatePaperPositionExit({ side: 'BUY', stopLoss: 130, target: 120 }, 125), 'SL_HIT');
});

test('paper persistence normalizes ownership and removes broker-only fields', () => {
  const result = normalizePaperTradingPayload({ bots: [bot], tradeHistory: [] }, user);
  assert.equal(result.bots[0].userId, user.id);
  assert.equal(result.bots[0].userName, user.name);
  assert.equal(result.bots[0].executionMode, 'PAPER');
  assert.equal(result.bots[0].executionBroker, undefined);
  assert.equal(result.bots[0].liveConditions, undefined);
});

test('paper persistence rejects live bots and malformed trade records', () => {
  assert.throws(() => normalizePaperTradingPayload({ bots: [{ ...bot, executionMode: 'LIVE_BROKER' }], tradeHistory: [] }, user), /Live broker bots/);
  assert.throws(() => normalizePaperTradingPayload({ bots: [bot], tradeHistory: [{ id: 'bad' }] }, user), /Invalid paper trade status/);
});

test('paper persistence retains exact option contracts and leg-level P&L and charges', () => {
  const trade = {
    id: 'fno-trade-1', botId: 'bot-1', strategyName: 'NIFTY paper', segment: 'FNO', symbol: 'NIFTY',
    contractDisplay: 'NIFTY26NOV25000CE', side: 'SELL', entryPrice: 49.9, exitPrice: 66.1, quantity: 65,
    grossPnl: -1053, brokerageAndTaxes: 42, netPnl: -1095, entryTime: '23/11/2026 09:30:00 IST',
    exitTime: '23/11/2026 09:31:00 IST', status: 'SL_HIT',
    optionLegs: [{
      legId: 'ce-short', contract: 'NIFTY26NOV25000CE', action: 'SELL', quantity: 65, optionType: 'CE',
      strike: 25000, expiryDate: '2026-11-26', entryReferencePrice: 50, exitReferencePrice: 66,
      entryPrice: 49.9, exitPrice: 66.1, grossPnl: -1053, charges: 42,
      chargeBreakdown: { brokerage: 40, stt: 1, exchangeTurnoverCharges: 0.2, gst: 0.7, sebiCharges: 0.1,
        stampDuty: 0, totalCharges: 42, scheduleId: 'test', usesEstimatedLegacyExchangeRates: false },
    }],
  };
  const result = normalizePaperTradingPayload({ bots: [bot], tradeHistory: [trade] }, user);
  assert.equal(result.tradeHistory[0].optionLegs?.[0].contract, 'NIFTY26NOV25000CE');
  assert.equal(result.tradeHistory[0].optionLegs?.[0].expiryDate, '2026-11-26');
  assert.equal(result.tradeHistory[0].optionLegs?.[0].chargeBreakdown?.totalCharges, 42);
});

test('paper basket positions survive normalization and stale browser-state merging', () => {
  const basket = {
    ...bot, activePosition: undefined, runtimeUpdatedAt: 200, adjustmentReentries: 1, pendingAdjustmentReentry: true,
    activeOptionPositions: [{
      legId: 'ce-short', action: 'SELL', optionType: 'CE', expiryFlag: 'W', securityId: '123456',
      exchangeSegment: 'NSE_FNO', tradingSymbol: 'NIFTY26NOV25000CE', expiryDate: '2026-11-26', strike: 25000,
      quantity: 65, entryPrice: 49.9, currentPrice: 51.2, stopLoss: 65, target: 20,
      bestPrice: 45.3, entryTime: '23/11/2026 09:30:00 IST', quoteUpdatedAt: '2026-11-23T04:01:00.000Z',
    }],
  };
  const normalized = normalizePaperTradingPayload({ bots: [basket], tradeHistory: [] }, user);
  assert.equal(normalized.bots[0].activeOptionPositions?.[0].securityId, '123456');
  assert.equal(normalized.bots[0].adjustmentReentries, 1);
  assert.equal(normalized.bots[0].pendingAdjustmentReentry, true);
  const staleClient = { ...normalized.bots[0], activeOptionPositions: undefined, runtimeUpdatedAt: 100 };
  const merged = mergePaperRuntimeState({ bots: [staleClient], tradeHistory: [] }, { bots: normalized.bots, tradeHistory: [] });
  assert.equal(merged.bots[0].activeOptionPositions?.[0].tradingSymbol, 'NIFTY26NOV25000CE');
  assert.equal(merged.bots[0].adjustmentReentries, 1);
  assert.equal(merged.bots[0].pendingAdjustmentReentry, true);
});

test('stale browser paper saves cannot restore an older server position or status', () => {
  const normalized = normalizePaperTradingPayload({ bots: [bot], tradeHistory: [] }, user);
  const incomingBot = { ...normalized.bots[0], runtimeUpdatedAt: 100, controlUpdatedAt: 0 };
  const serverBot = { ...normalized.bots[0], status: 'stopped' as const, activePosition: undefined,
    currentPnl: -25, realizedPnl: -25, tradesCount: 1, runtimeUpdatedAt: 200, controlUpdatedAt: 0 };
  const merged = mergePaperRuntimeState({ bots: [incomingBot], tradeHistory: [] }, { bots: [serverBot], tradeHistory: [] });
  assert.equal(merged.bots[0].status, 'stopped');
  assert.equal(merged.bots[0].activePosition, undefined);
  assert.equal(merged.bots[0].currentPnl, -25);
  assert.equal(merged.bots[0].tradesCount, 1);

  const paused = mergePaperRuntimeState({ bots: [{ ...incomingBot, status: 'paused', controlUpdatedAt: 300 }], tradeHistory: [] }, { bots: [serverBot], tradeHistory: [] });
  assert.equal(paused.bots[0].status, 'paused');
  assert.equal(paused.bots[0].activePosition, undefined);
});
