import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle, PaperBot, Strategy, StrategyOptionLeg } from '../types/trading';
import { processPaperOptionStrategySnapshot, processPaperStrategyCandle, squareOffPaperPosition, validatePaperStrategyData } from './paperTradingEngine';
import type { DhanOptionContract } from './dhanHistoricalOptionStore';
import type { PaperOptionQuote } from './paperOptionContractResolver';
import { fetchTimestampedDhanOptionChains, parseDhanFullQuotePacket } from './dhanLiveMarketFeed';

function candle(close: number, minute: number, overrides: Partial<Candle> = {}): Candle {
  const timestamp = Date.parse('2026-01-05T03:45:00Z') + minute * 60_000;
  return { time: `2026-01-05 ${String(9 + Math.floor((15 + minute) / 60)).padStart(2, '0')}:${String((15 + minute) % 60).padStart(2, '0')}`,
    timestamp, open: close, high: close + 0.5, low: close - 0.5, close, volume: 1000, ...overrides };
}

function strategy(overrides: Partial<Strategy> = {}): Strategy {
  return {
    id: 's1', name: 'EMA paper', description: '', segment: 'EQUITY', symbol: 'RELIANCE', timeframe: '1m',
    productType: 'MIS', strategyType: 'INDICATOR_CROSSOVER', indicators: [{ type: 'EMA', period: 2 }, { type: 'EMA', period: 3 }],
    entryRules: [{ id: 'entry', indicatorA: 'EMA_2', operator: 'CROSSES_ABOVE', indicatorB: 'EMA_3' }],
    exitRules: [], stopLossPercent: 2, targetPercent: 4, equityShares: 10,
    createdAt: '2026-01-01T00:00:00.000Z', ...overrides,
  };
}

function bot(overrides: Partial<PaperBot> = {}): PaperBot {
  return {
    id: 'b1', strategyId: 's1', strategyName: 'EMA paper', userId: 'u1', userName: 'Test', segment: 'EQUITY',
    symbol: 'RELIANCE', contractDisplay: 'RELIANCE', status: 'active', executionMode: 'PAPER', allocatedCapital: 100_000,
    currentPnl: 0, realizedPnl: 0, currentPnlPercent: 0, tradesCount: 0, winCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z', ...overrides,
  };
}

const assumptions = { slippagePercent: 0.1, bidAskSpreadPercent: 0.2, brokeragePerOrder: 20 };

function timestampedPacket(securityId: string, price: number, bid: number, ask: number, receivedAt: number): ArrayBuffer {
  const packet = new ArrayBuffer(162);
  const view = new DataView(packet);
  view.setUint8(0, 8); view.setInt16(1, 162, true); view.setUint8(3, 2); view.setInt32(4, Number(securityId), true);
  view.setFloat32(8, price, true); view.setInt32(14, Math.floor((receivedAt - 1_000) / 1000), true);
  view.setFloat32(46, price, true); view.setFloat32(50, price - 1, true);
  view.setFloat32(54, price + 1, true); view.setFloat32(58, price - 1, true);
  view.setUint32(62, 100, true); view.setUint32(66, 100, true);
  view.setFloat32(74, bid, true); view.setFloat32(78, ask, true);
  return packet;
}

test('paper engine opens only on a completed shared strategy signal and applies adverse fills', () => {
  const bars = [candle(100, 0), candle(100, 1), candle(100, 2), candle(103, 3)];
  const result = processPaperStrategyCandle({ bot: bot(), strategy: strategy(), candles: bars, assumptions });
  assert.equal(result.event, 'ENTRY');
  assert.equal(result.bot.activePosition?.side, 'BUY');
  assert.equal(result.bot.activePosition?.quantity, 10);
  assert.equal(result.bot.activePosition?.entryPrice, 103.21);
  assert.equal(result.bot.tradesCount, 0);
});

test('paper engine charges stop exits and conservatively resolves same-candle stop/target ambiguity', () => {
  const strategyValue = strategy();
  const open = processPaperStrategyCandle({
    bot: bot(), strategy: strategyValue,
    candles: [candle(100, 0), candle(100, 1), candle(100, 2), candle(103, 3)], assumptions,
  });
  const position = open.bot.activePosition!;
  const riskBar = candle(103, 4, { open: 103, high: position.target + 1, low: position.stopLoss - 1, close: position.stopLoss - 0.5 });
  const exit = processPaperStrategyCandle({
    bot: open.bot, strategy: strategyValue,
    candles: [candle(100, 0), candle(100, 1), candle(100, 2), candle(103, 3), riskBar], assumptions,
  });
  assert.equal(exit.event, 'SL_HIT');
  assert.equal(exit.trade?.status, 'SL_HIT');
  assert.ok((exit.trade?.brokerageAndTaxes || 0) > 0);
  assert.equal(exit.trade?.netPnl, Number(((exit.trade?.grossPnl || 0) - (exit.trade?.brokerageAndTaxes || 0)).toFixed(2)));
  assert.equal(exit.bot.activePosition, undefined);
  assert.equal(exit.bot.status, 'stopped');
  assert.equal(exit.bot.tradesCount, 1);
});

test('F&O paper entry resolves a current contract and fills from the exact option-chain quote', () => {
  const fnoLeg: StrategyOptionLeg = {
    id: 'ce-short', action: 'SELL', optionType: 'CE', expiryType: 'CURRENT_WEEKLY',
    strikeSelection: 'ATM', lots: 1, lotSize: 65, quantity: 65,
    stopLossType: 'PREMIUM_PRICE', stopLossValue: 65,
  };
  const fnoStrategy = strategy({
    segment: 'FNO', symbol: 'NIFTY', strategyType: 'MULTI_LEG_OPTIONS', multiLegs: [fnoLeg],
    backtestConfig: undefined,
  });
  const fnoBot = bot({ segment: 'FNO', symbol: 'NIFTY', lastProcessedCandleAt: 0 });
  const contracts: DhanOptionContract[] = [
    { underlying: 'NIFTY', securityId: '1025000', tradingSymbol: 'NIFTY26NOV25000CE', expiryDate: '2026-11-26', expiryFlag: 'W', optionType: 'CE', strike: 25000, exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' },
    { underlying: 'NIFTY', securityId: '1025050', tradingSymbol: 'NIFTY26NOV25050CE', expiryDate: '2026-11-26', expiryFlag: 'W', optionType: 'CE', strike: 25050, exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' },
  ];
  const quote: PaperOptionQuote = { strike: 25000, optionType: 'CE', securityId: '1025000', lastPrice: 50, bid: 49.9, ask: 50.1, delta: 0.5 };
  const market = (now: number, lastPrice: number) => ({
    spot: 25010, contracts, now,
    chains: [{ expiry: '2026-11-26', updatedAt: new Date(now).toISOString(), quotes: [{ ...quote, lastPrice }] }],
  });
  const sample = { ...candle(25010, 3), timestamp: Date.parse('2026-11-23T04:00:00.000Z') };
  const opened = processPaperOptionStrategySnapshot({
    bot: fnoBot, strategy: fnoStrategy, candles: [candle(25000, 1), candle(25005, 2), sample], newCandle: sample,
    ...market(Date.parse('2026-11-23T04:00:00.000Z'), 50), assumptions,
  });
  assert.equal(opened.event, 'ENTRY');
  assert.equal(opened.bot.activeOptionPositions?.length, 1);
  assert.equal(opened.bot.activeOptionPositions?.[0].strike, 25000);
  assert.equal(opened.bot.activeOptionPositions?.[0].entryPrice, 49.9);
  assert.equal(opened.bot.activeOptionPositions?.[0].quantity, 65);
  assert.equal(opened.bot.activePosition, undefined);
});

test('F&O paper trailing stop applies the configured trigger, initial lock, and stepped lock', () => {
  const fnoLeg: StrategyOptionLeg = {
    id: 'ce-short', action: 'SELL', optionType: 'CE', expiryType: 'CURRENT_WEEKLY',
    strikeSelection: 'ATM', lots: 1, lotSize: 65, quantity: 65,
    trailingSlEnabled: true, trailingSlType: 'PERCENT', trailingSlTrigger: 15,
    trailingSlLockAt: 0, trailingSlStepGain: 10, trailingSlStepTrail: 5,
  };
  const fnoStrategy = strategy({ segment: 'FNO', symbol: 'NIFTY', strategyType: 'MULTI_LEG_OPTIONS', multiLegs: [fnoLeg], backtestConfig: undefined });
  const fnoBot = bot({ segment: 'FNO', symbol: 'NIFTY', lastProcessedCandleAt: 0 });
  const contracts: DhanOptionContract[] = [
    { underlying: 'NIFTY', securityId: '1025000', tradingSymbol: 'NIFTY26NOV25000CE', expiryDate: '2026-11-26', expiryFlag: 'W', optionType: 'CE', strike: 25000, exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' },
    { underlying: 'NIFTY', securityId: '1025050', tradingSymbol: 'NIFTY26NOV25050CE', expiryDate: '2026-11-26', expiryFlag: 'W', optionType: 'CE', strike: 25050, exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' },
  ];
  const sample = { ...candle(25010, 3), timestamp: Date.parse('2026-11-23T04:00:00.000Z') };
  const chain = (now: number, lastPrice: number) => [{ expiry: '2026-11-26', updatedAt: new Date(now).toISOString(),
    quotes: [{ strike: 25000, optionType: 'CE' as const, securityId: '1025000', lastPrice, bid: lastPrice - 0.1, ask: lastPrice + 0.1, delta: 0.5 }] }];
  const opened = processPaperOptionStrategySnapshot({ bot: fnoBot, strategy: fnoStrategy,
    candles: [candle(25000, 1), candle(25005, 2), sample], newCandle: sample, spot: 25010, contracts,
    chains: chain(sample.timestamp, 50), now: sample.timestamp, assumptions });
  const entryPrice = opened.bot.activeOptionPositions?.[0].entryPrice;
  assert.ok(entryPrice);
  const triggerTime = sample.timestamp + 15_000;
  const triggered = processPaperOptionStrategySnapshot({ bot: opened.bot, strategy: fnoStrategy,
    candles: [candle(25000, 1), candle(25005, 2), sample], spot: 25010, contracts,
    chains: chain(triggerTime, entryPrice * 0.84), now: triggerTime, assumptions });
  assert.ok(Math.abs((triggered.bot.activeOptionPositions?.[0].stopLoss || 0) - entryPrice) < 0.02);
  const steppedTime = triggerTime + 15_000;
  const stepped = processPaperOptionStrategySnapshot({ bot: triggered.bot, strategy: fnoStrategy,
    candles: [candle(25000, 1), candle(25005, 2), sample], spot: 25010, contracts,
    chains: chain(steppedTime, entryPrice * 0.70), now: steppedTime, assumptions });
  assert.ok(Math.abs((stepped.bot.activeOptionPositions?.[0].stopLoss || 0) - entryPrice * 0.95) < 0.02);
});

test('F&O ANY_LEG_PRICE adjustment squares off the basket and re-enters on the next completed bar', () => {
  const fnoLeg: StrategyOptionLeg = { id: 'ce-short', action: 'SELL', optionType: 'CE', expiryType: 'CURRENT_WEEKLY',
    strikeSelection: 'ATM', lots: 1, lotSize: 65, quantity: 65 };
  const fnoStrategy = strategy({
    segment: 'FNO', symbol: 'NIFTY', strategyType: 'MULTI_LEG_OPTIONS', multiLegs: [fnoLeg],
    adjustmentRules: [{ triggerType: 'ANY_LEG_PRICE_REACHED', triggerValue: 30, actionOnTrigger: 'SQUARE_OFF_ALL_AND_REENTER',
      reEntryMode: 'ASAP_SAME_RULE', continuousRepeat: true, maxRepeats: 2 }],
  });
  const fnoBot = bot({ segment: 'FNO', symbol: 'NIFTY', lastProcessedCandleAt: 0 });
  const contracts: DhanOptionContract[] = [
    { underlying: 'NIFTY', securityId: '1025000', tradingSymbol: 'NIFTY26NOV25000CE', expiryDate: '2026-11-26', expiryFlag: 'W', optionType: 'CE', strike: 25000, exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' },
    { underlying: 'NIFTY', securityId: '1025050', tradingSymbol: 'NIFTY26NOV25050CE', expiryDate: '2026-11-26', expiryFlag: 'W', optionType: 'CE', strike: 25050, exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' },
  ];
  const sample1 = { ...candle(25010, 3), timestamp: Date.parse('2026-11-23T04:00:00.000Z') };
  const chain = (now: number, lastPrice: number) => [{ expiry: '2026-11-26', updatedAt: new Date(now).toISOString(),
    quotes: [{ strike: 25000, optionType: 'CE' as const, securityId: '1025000', lastPrice, bid: lastPrice - 0.1, ask: lastPrice + 0.1, delta: 0.5 }] }];
  const now1 = sample1.timestamp;
  const opened = processPaperOptionStrategySnapshot({ bot: fnoBot, strategy: fnoStrategy,
    candles: [candle(25000, 1), candle(25005, 2), sample1], newCandle: sample1, spot: 25010, contracts,
    chains: chain(now1, 25), now: now1, assumptions });
  assert.equal(opened.event, 'ENTRY');
  const triggerTime = now1 + 15_000;
  const closed = processPaperOptionStrategySnapshot({ bot: opened.bot, strategy: fnoStrategy,
    candles: [candle(25000, 1), candle(25005, 2), sample1], spot: 25010, contracts,
    chains: chain(triggerTime, 31), now: triggerTime, assumptions });
  assert.equal(closed.event, 'SQUARED_OFF');
  assert.equal(closed.trade?.status, 'SQUARED_OFF');
  assert.equal(closed.bot.status, 'active');
  assert.equal(closed.bot.pendingAdjustmentReentry, true);
  assert.equal(closed.bot.adjustmentReentries, 1);
  assert.equal(closed.bot.activeOptionPositions, undefined);

  const sample2 = { ...sample1, time: '2026-11-23 09:31', timestamp: now1 + 60_000 };
  const reentered = processPaperOptionStrategySnapshot({ bot: closed.bot, strategy: fnoStrategy,
    candles: [candle(25000, 1), candle(25005, 2), sample1, sample2], newCandle: sample2, spot: 25010, contracts,
    chains: chain(sample2.timestamp, 24), now: sample2.timestamp, assumptions });
  assert.equal(reentered.event, 'ENTRY');
  assert.equal(reentered.bot.pendingAdjustmentReentry, false);
  assert.equal(reentered.bot.activeOptionPositions?.length, 1);
  assert.match(reentered.bot.orderSequenceLog?.at(-1) || '', /adjustment re-entry/);
});

test('F&O paper exits by a leg premium stop and reconciles contract-level net P&L', () => {
  const fnoLeg: StrategyOptionLeg = {
    id: 'ce-short', action: 'SELL', optionType: 'CE', expiryType: 'CURRENT_WEEKLY',
    strikeSelection: 'ATM', lots: 1, lotSize: 65, quantity: 65,
    stopLossType: 'PREMIUM_PRICE', stopLossValue: 65,
  };
  const fnoStrategy = strategy({ segment: 'FNO', symbol: 'NIFTY', strategyType: 'MULTI_LEG_OPTIONS', multiLegs: [fnoLeg] });
  const fnoBot = bot({ segment: 'FNO', symbol: 'NIFTY', lastProcessedCandleAt: 0 });
  const contracts: DhanOptionContract[] = [
    { underlying: 'NIFTY', securityId: '1025000', tradingSymbol: 'NIFTY26NOV25000CE', expiryDate: '2026-11-26', expiryFlag: 'W', optionType: 'CE', strike: 25000, exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' },
    { underlying: 'NIFTY', securityId: '1025050', tradingSymbol: 'NIFTY26NOV25050CE', expiryDate: '2026-11-26', expiryFlag: 'W', optionType: 'CE', strike: 25050, exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' },
  ];
  const sample = { ...candle(25010, 3), timestamp: Date.parse('2026-11-23T04:00:00.000Z') };
  const opened = processPaperOptionStrategySnapshot({
    bot: fnoBot, strategy: fnoStrategy, candles: [candle(25000, 1), candle(25005, 2), sample], newCandle: sample,
    spot: 25010, contracts, chains: [{ expiry: '2026-11-26', updatedAt: '2026-11-23T04:00:00.000Z', quotes: [{ strike: 25000, optionType: 'CE', securityId: '1025000', lastPrice: 50, bid: 49.9, ask: 50.1, delta: 0.5 }] }],
    now: Date.parse('2026-11-23T04:00:00.000Z'), assumptions,
  });
  const exited = processPaperOptionStrategySnapshot({
    bot: opened.bot, strategy: fnoStrategy, candles: [candle(25000, 1), candle(25005, 2), sample],
    spot: 25010, contracts, chains: [{ expiry: '2026-11-26', updatedAt: '2026-11-23T04:00:15.000Z', quotes: [{ strike: 25000, optionType: 'CE', securityId: '1025000', lastPrice: 66, bid: 65.9, ask: 66.1, delta: 0.5 }] }],
    now: Date.parse('2026-11-23T04:00:15.000Z'), assumptions,
  });
  assert.equal(exited.event, 'SL_HIT');
  assert.equal(exited.trade?.optionLegs?.[0].contract, 'NIFTY26NOV25000CE');
  assert.equal(exited.trade?.optionLegs?.[0].quantity, 65);
  assert.equal(exited.trade?.grossPnl, exited.trade?.optionLegs?.reduce((sum, leg) => sum + leg.grossPnl, 0));
  assert.equal(exited.trade?.netPnl, Number(((exited.trade?.grossPnl || 0) - (exited.trade?.brokerageAndTaxes || 0)).toFixed(2)));
  assert.equal(exited.bot.activeOptionPositions, undefined);
  assert.equal(exited.bot.status, 'stopped');
});

test('timestamped Dhan option quotes flow through F&O paper entry and exit marks', async () => {
  const now = Date.parse('2026-11-23T04:00:00.000Z');
  const leg: StrategyOptionLeg = {
    id: 'ce-short', action: 'SELL', optionType: 'CE', expiryType: 'CURRENT_WEEKLY',
    strikeSelection: 'ATM', lots: 1, lotSize: 65, quantity: 65,
    stopLossType: 'PREMIUM_PRICE', stopLossValue: 65,
  };
  const fnoStrategy = strategy({ segment: 'FNO', symbol: 'NIFTY', strategyType: 'MULTI_LEG_OPTIONS', multiLegs: [leg] });
  const fnoBot = bot({ segment: 'FNO', symbol: 'NIFTY', lastProcessedCandleAt: 0 });
  const contracts: DhanOptionContract[] = [
    { underlying: 'NIFTY', securityId: '1025000', tradingSymbol: 'NIFTY26NOV25000CE', expiryDate: '2026-11-26', expiryFlag: 'W', optionType: 'CE', strike: 25000, exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' },
    { underlying: 'NIFTY', securityId: '1025050', tradingSymbol: 'NIFTY26NOV25050CE', expiryDate: '2026-11-26', expiryFlag: 'W', optionType: 'CE', strike: 25050, exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' },
  ];
  const restChain = { symbol: 'NIFTY', expiry: '2026-11-26', underlyingPrice: 25010, quotes: [
    { strike: 25000, optionType: 'CE' as const, securityId: '1025000', lastPrice: 50, bid: 49.9, ask: 50.1,
      volume: 100, openInterest: 500, impliedVolatility: 0.2, delta: 0.5, gamma: 0.01, theta: -0.02, vega: 0.03 },
  ] };
  const buildMarketChain = async (receivedAt: number, premium: number) => {
    const chain = (await fetchTimestampedDhanOptionChains({
      credentials: { clientId: '123456789', accessToken: 'mock-valid-token-for-feed-test' },
      now: () => receivedAt,
      chains: [restChain], contracts,
      fetchQuotes: async ({ instruments }) => [parseDhanFullQuotePacket(
        timestampedPacket(instruments[0].securityId, premium, premium - 0.1, premium + 0.1, receivedAt), receivedAt,
      )!],
    }))[0];
    return { expiry: chain.expiry, updatedAt: chain.updatedAt, quotes: chain.quotes };
  };
  const sample = { ...candle(25010, 3), timestamp: now };
  const entryChain = await buildMarketChain(now, 51);
  const opened = processPaperOptionStrategySnapshot({
    bot: fnoBot, strategy: fnoStrategy, candles: [candle(25000, 1), candle(25005, 2), sample], newCandle: sample,
    spot: 25010, contracts, chains: [entryChain], now, assumptions,
  });
  assert.equal(opened.event, 'ENTRY');
  assert.equal(opened.bot.activeOptionPositions?.[0].currentPrice, 51);
  assert.equal(opened.bot.activeOptionPositions?.[0].quoteUpdatedAt, new Date(now).toISOString());
  assert.ok((opened.bot.activeOptionPositions?.[0].entryPrice || 0) < 51);

  const exitNow = now + 15_000;
  const exitChain = await buildMarketChain(exitNow, 117);
  const exited = processPaperOptionStrategySnapshot({
    bot: opened.bot, strategy: fnoStrategy, candles: [candle(25000, 1), candle(25005, 2), sample], newCandle: sample,
    spot: 25010, contracts, chains: [exitChain], now: exitNow, assumptions,
  });
  assert.equal(exited.event, 'SL_HIT');
  assert.equal(exited.trade?.optionLegs?.[0].contract, 'NIFTY26NOV25000CE');
  assert.equal(exited.trade?.netPnl, Number(((exited.trade?.grossPnl || 0) - (exited.trade?.brokerageAndTaxes || 0)).toFixed(2)));
});

test('paper data compatibility blocks volume and VWAP rules without interval-volume data', () => {
  assert.match(validatePaperStrategyData(strategy({ entryRules: [{ id: 'volume', indicatorA: 'VOLUME', operator: 'GREATER_THAN', indicatorB: 'VALUE', thresholdValue: 1 }] })).join(' '), /interval volume/);
  assert.match(validatePaperStrategyData(strategy({ indicators: [{ type: 'VWAP', period: 1 }] })).join(' '), /interval volume/);
});

test('F&O paper validation reports adjustment actions and re-entry modes the runtime cannot safely execute', () => {
  const base: Strategy = { ...strategy(), segment: 'FNO', symbol: 'NIFTY', multiLegs: [{ id: 'ce', action: 'BUY', optionType: 'CE',
    expiryType: 'CURRENT_WEEKLY', strikeSelection: 'ATM', lots: 1, lotSize: 65, quantity: 65 }] };
  assert.match(validatePaperStrategyData({ ...base, adjustmentRules: [{ triggerType: 'ANY_LEG_PRICE_REACHED', triggerValue: 30,
    actionOnTrigger: 'SQUARE_OFF_LEG', reEntryMode: 'NONE', continuousRepeat: false }] }).join(' '), /SQUARE_OFF_LEG adjustment action is not supported/);
  assert.match(validatePaperStrategyData({ ...base, adjustmentRules: [{ triggerType: 'ANY_LEG_PRICE_REACHED', triggerValue: 30,
    actionOnTrigger: 'SQUARE_OFF_ALL_AND_REENTER', reEntryMode: 'RE_COST', continuousRepeat: false }] }).join(' '), /RE_COST adjustment re-entry mode is not supported/);
});

test('paused paper bots continue managing open-position exits but do not re-enter', () => {
  const strategyValue = strategy({ backtestConfig: { overallReentryOnSl: { enabled: true, mode: 'RE_ASAP', maxCount: 3 } } as Strategy['backtestConfig'] });
  const open = processPaperStrategyCandle({
    bot: bot(), strategy: strategyValue,
    candles: [candle(100, 0), candle(100, 1), candle(100, 2), candle(103, 3)], assumptions,
  });
  assert.ok(open.bot.activePosition);
  const paused = { ...open.bot, status: 'paused' as const };
  const riskBar = candle(100, 4, { open: 102, high: 103, low: paused.activePosition!.stopLoss - 1, close: paused.activePosition!.stopLoss - 0.5 });
  assert.ok(riskBar.low <= paused.activePosition!.stopLoss);
  const exit = processPaperStrategyCandle({ bot: paused, strategy: strategyValue,
    candles: [candle(100, 0), candle(100, 1), candle(100, 2), candle(103, 3), riskBar], assumptions });
  assert.equal(exit.event, 'SL_HIT');
  assert.equal(exit.bot.status, 'paused');
  assert.equal(exit.bot.activePosition, undefined);
});

test('risk square-off closes a virtual position at the marked price with charges and pauses the bot', () => {
  const opened = processPaperStrategyCandle({
    bot: bot(), strategy: strategy(),
    candles: [candle(100, 0), candle(100, 1), candle(100, 2), candle(103, 3)], assumptions,
  });
  const result = squareOffPaperPosition({
    bot: opened.bot, strategy: strategy(), price: 102, timestamp: candle(102, 4).timestamp,
    assumptions, auditLabel: 'MAX DAILY LOSS',
  });
  assert.equal(result.event, 'SQUARED_OFF');
  assert.equal(result.bot.status, 'paused');
  assert.equal(result.bot.activePosition, undefined);
  assert.equal(result.trade?.exitPrice, 101.8);
  assert.match(result.bot.orderSequenceLog?.at(-1) || '', /MAX DAILY LOSS/);
});
