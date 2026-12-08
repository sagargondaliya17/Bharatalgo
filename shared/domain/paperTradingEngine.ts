import type { Candle, ExecutedTrade, PaperBot, PaperOptionPosition, Strategy, StrategyOptionLeg } from '../types/trading';
import { calculateIndianCharges, formatToIST } from './calculations';
import { advanceOptionLegTrailingStop, validateOptionLegRisk } from './optionLegRisk';
import type { DhanOptionContract } from './dhanHistoricalOptionStore';
import { paperOptionLegExpiry, resolvePaperOptionLeg, type PaperOptionQuote } from './paperOptionContractResolver';
import {
  buildStrategySignalSeries,
  evaluateStrategyEntrySignal,
  evaluateStrategyExitSignal,
  validateStrategyConditions,
} from './strategySignalEngine';

export interface PaperExecutionAssumptions {
  slippagePercent: number;
  bidAskSpreadPercent: number;
  brokeragePerOrder: number;
}

export interface PaperCandleResult {
  bot: PaperBot;
  trade?: ExecutedTrade;
  event?: 'ENTRY' | 'TARGET_HIT' | 'SL_HIT' | 'SQUARED_OFF' | 'AMBIGUOUS_SIGNAL' | 'CAPITAL_REJECTED';
}

export function validatePaperStrategyData(strategy: Strategy): string[] {
  const issues: string[] = [];
  if (strategy.segment === 'FNO') {
    const legs = strategy.multiLegs || [];
    if (!legs.length) issues.push('F&O paper execution requires at least one explicit option leg.');
    if (legs.some((leg) => leg.optionType === 'FUT')) issues.push('Futures paper execution is not available; configure CE or PE option legs.');
    if (legs.some((leg) => !Number.isSafeInteger(leg.quantity) || leg.quantity <= 0 || leg.quantity > 1_000_000)) {
      issues.push('Every F&O paper leg requires a valid whole-number quantity.');
    }
    for (const leg of legs) {
      issues.push(...validateOptionLegRisk(leg).map((issue) => `Leg ${leg.id}: ${issue}`));
    }
    if (legs.some((leg) => leg.strikeSelection === 'POINTS_OFFSET' && (!Number.isFinite(leg.strikePrice) || (leg.strikePrice || 0) <= 0))) {
      issues.push('Every exact-strike F&O leg requires a positive strike price.');
    }
    const params = strategy.backtestConfig;
    if ((params?.overallStopLoss?.enabled && params.overallStopLoss.type === 'POINTS') ||
        (params?.overallTarget?.enabled && params.overallTarget.type === 'POINTS')) {
      issues.push('F&O paper execution currently requires overall stop and target units of amount or percent; point-based overall risk is not supported.');
    }
    const adjustment = strategy.adjustmentRules?.[0];
    if ((strategy.adjustmentRules?.length || 0) > 1) issues.push('F&O paper execution currently supports one adjustment rule at a time.');
    if (adjustment && (!Number.isFinite(adjustment.triggerValue) || adjustment.triggerValue <= 0)) {
      issues.push('The F&O paper adjustment trigger must be a positive value.');
    }
    if (adjustment?.maxRepeats !== undefined && (!Number.isSafeInteger(adjustment.maxRepeats) || adjustment.maxRepeats < 0 || adjustment.maxRepeats > 1000)) {
      issues.push('The F&O paper adjustment repeat limit must be a whole number from 0 to 1,000.');
    }
    if (adjustment && !['ANY_LEG_PRICE_REACHED', 'PORTFOLIO_MTM_LOSS', 'PORTFOLIO_MTM_PROFIT'].includes(adjustment.triggerType)) {
      issues.push(`The ${adjustment.triggerType} adjustment trigger is not supported by F&O paper execution.`);
    }
    if (adjustment && !['SQUARE_OFF_ALL', 'SQUARE_OFF_ALL_AND_REENTER'].includes(adjustment.actionOnTrigger)) {
      issues.push(`The ${adjustment.actionOnTrigger} adjustment action is not supported by F&O paper execution.`);
    }
    if (adjustment?.actionOnTrigger === 'SQUARE_OFF_ALL_AND_REENTER' && adjustment.reEntryMode !== 'ASAP_SAME_RULE' && adjustment.reEntryMode !== 'NONE') {
      issues.push(`The ${adjustment.reEntryMode} adjustment re-entry mode is not supported by F&O paper execution.`);
    }
  }
  if (!['1m', '5m', '15m'].includes(strategy.timeframe)) issues.push(`The ${strategy.timeframe} paper timeframe is not supported by sampled quote execution.`);
  const configuredIndicators = (strategy.indicators || []).map((indicator) => indicator.type.toUpperCase());
  const referencedIndicators = [...(strategy.entryRules || []), ...(strategy.exitRules || [])]
    .flatMap((rule) => [rule.indicatorA, rule.indicatorB]).map((value) => value.trim().toUpperCase());
  if ([...configuredIndicators, ...referencedIndicators].some((indicator) => indicator === 'VWAP' || indicator === 'VOLUME')) {
    issues.push('Volume and VWAP conditions require interval volume, which is not present in sampled quote candles.');
  }
  return issues;
}

function istMinuteOfDay(timestamp: number): number {
  const timestampMs = timestamp < 1_000_000_000_000 ? timestamp * 1000 : timestamp;
  const dayMs = 86_400_000;
  return Math.floor((((timestampMs + 330 * 60_000) % dayMs) + dayMs) % dayMs / 60_000);
}

function parseMinute(value?: string): number | null {
  const match = value?.match(/^(\d{1,2}):(\d{2})$/);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function adverseFill(reference: number, orderSide: 'BUY' | 'SELL', assumptions: PaperExecutionAssumptions): number {
  const impact = (Math.max(0, assumptions.slippagePercent) + Math.max(0, assumptions.bidAskSpreadPercent) / 2) / 100;
  return Number((reference * (orderSide === 'BUY' ? 1 + impact : 1 - impact)).toFixed(2));
}

function validCandle(candle: Candle): boolean {
  return [candle.timestamp, candle.open, candle.high, candle.low, candle.close]
      .every(Number.isFinite) && candle.timestamp > 0 && candle.open > 0 && candle.close > 0 &&
    candle.low > 0 && candle.high >= Math.max(candle.open, candle.close) && candle.low <= Math.min(candle.open, candle.close);
}

function exitFromRisk(position: NonNullable<PaperBot['activePosition']>, candle: Candle): { status: 'SL_HIT' | 'TARGET_HIT'; referencePrice: number } | null {
  if (position.side === 'BUY') {
    if (position.stopLoss > 0 && candle.low <= position.stopLoss) {
      return { status: 'SL_HIT', referencePrice: candle.open <= position.stopLoss ? candle.open : position.stopLoss };
    }
    if (position.target > 0 && candle.high >= position.target) {
      return { status: 'TARGET_HIT', referencePrice: candle.open >= position.target ? candle.open : position.target };
    }
  } else {
    if (position.stopLoss > 0 && candle.high >= position.stopLoss) {
      return { status: 'SL_HIT', referencePrice: candle.open >= position.stopLoss ? candle.open : position.stopLoss };
    }
    if (position.target > 0 && candle.low <= position.target) {
      return { status: 'TARGET_HIT', referencePrice: candle.open <= position.target ? candle.open : position.target };
    }
  }
  return null;
}

function buildTrade(bot: PaperBot, position: NonNullable<PaperBot['activePosition']>, candle: Candle,
  reason: 'SL_HIT' | 'TARGET_HIT' | 'SQUARED_OFF', referencePrice: number,
  strategy: Strategy, assumptions: PaperExecutionAssumptions): ExecutedTrade {
  const exitPrice = adverseFill(referencePrice, position.side === 'BUY' ? 'SELL' : 'BUY', assumptions);
  const exitTime = formatToIST(candle.timestamp);
  const charges = calculateIndianCharges({
    segment: 'EQUITY', isOptions: false,
    buyPrice: position.side === 'BUY' ? position.entryPrice : exitPrice,
    sellPrice: position.side === 'BUY' ? exitPrice : position.entryPrice,
    quantity: position.quantity,
    productType: strategy.productType,
    buyDate: position.side === 'BUY' ? position.entryTime : exitTime,
    sellDate: position.side === 'BUY' ? exitTime : position.entryTime,
    brokeragePerOrder: assumptions.brokeragePerOrder,
  });
  return {
    id: `paper-${bot.id}-${candle.timestamp}`,
    botId: bot.id,
    strategyName: bot.strategyName,
    segment: 'EQUITY',
    symbol: bot.symbol,
    contractDisplay: bot.contractDisplay,
    side: position.side,
    entryPrice: position.entryPrice,
    exitPrice,
    quantity: position.quantity,
    grossPnl: charges.grossPnl,
    brokerageAndTaxes: charges.totalCharges,
    netPnl: charges.netPnl,
    chargeBreakdown: {
      brokerage: charges.brokerage,
      stt: charges.stt,
      exchangeTurnoverCharges: charges.exchangeTurnoverCharges,
      gst: charges.gst,
      sebiCharges: charges.sebiCharges,
      stampDuty: charges.stampDuty,
      totalCharges: charges.totalCharges,
      scheduleId: charges.scheduleId,
      usesEstimatedLegacyExchangeRates: charges.usesEstimatedLegacyExchangeRates,
    },
    entryTime: position.entryTime,
    exitTime,
    status: reason,
  };
}

/** Close a virtual equity position at a verified market-data mark, with the same fill and charge model. */
export function squareOffPaperPosition(input: {
  bot: PaperBot;
  strategy: Strategy;
  price: number;
  timestamp: number;
  assumptions: PaperExecutionAssumptions;
  auditLabel?: string;
}): PaperCandleResult {
  const { bot, strategy, price, timestamp, assumptions } = input;
  if (!bot.activePosition) return { bot };
  if (bot.executionMode !== 'PAPER') throw new Error('The paper engine refuses non-paper bots.');
  if (strategy.segment !== 'EQUITY' || bot.segment !== 'EQUITY') throw new Error('Only equity paper positions can be squared off with the current market quote feed.');
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(timestamp) || timestamp <= 0) throw new Error('A verified market price and timestamp are required to square off a paper position.');
  const candle: Candle = { time: formatToIST(timestamp), timestamp, open: price, high: price, low: price, close: price, volume: 0 };
  const trade = buildTrade(bot, bot.activePosition, candle, 'SQUARED_OFF', price, strategy, assumptions);
  const realizedPnl = Number(((bot.realizedPnl || 0) + trade.netPnl).toFixed(2));
  return {
    bot: {
      ...bot,
      status: 'paused',
      activePosition: undefined,
      realizedPnl,
      currentPnl: realizedPnl,
      currentPnlPercent: bot.allocatedCapital > 0 ? Number((realizedPnl / bot.allocatedCapital * 100).toFixed(2)) : 0,
      tradesCount: bot.tradesCount + 1,
      winCount: bot.winCount + (trade.netPnl > 0 ? 1 : 0),
      runtimeUpdatedAt: Date.now(),
      orderSequenceLog: [...(bot.orderSequenceLog || []), `${input.auditLabel || 'PAPER SQUARE-OFF'} ${trade.exitTime} · ${trade.netPnl.toFixed(2)} net`].slice(-40),
    },
    trade,
    event: 'SQUARED_OFF',
  };
}

function reentryAvailable(strategy: Strategy, reason: 'SL_HIT' | 'TARGET_HIT' | 'SQUARED_OFF', currentCount: number): boolean {
  if (reason === 'SL_HIT') {
    const config = strategy.backtestConfig?.overallReentryOnSl;
    return Boolean(config?.enabled && config.maxCount > currentCount);
  }
  if (reason === 'TARGET_HIT') {
    const config = strategy.backtestConfig?.overallReentryOnTarget;
    return Boolean(config?.enabled && config.maxCount > currentCount);
  }
  return false;
}

export function processPaperStrategyCandle(input: {
  bot: PaperBot;
  strategy: Strategy;
  candles: Candle[];
  assumptions: PaperExecutionAssumptions;
}): PaperCandleResult {
  const { bot, strategy, candles, assumptions } = input;
  if (bot.executionMode !== 'PAPER') throw new Error('The paper engine refuses non-paper bots.');
  if (bot.status === 'stopped' || (bot.status === 'paused' && !bot.activePosition)) return { bot };
  const dataIssues = validatePaperStrategyData(strategy);
  if (bot.segment !== strategy.segment || dataIssues.length) throw new Error(dataIssues.join(' ') || 'Paper bot and strategy segments do not match.');
  if (!candles.length || !validCandle(candles[candles.length - 1])) return { bot };
  if (strategy.id !== bot.strategyId || strategy.symbol.trim().toUpperCase() !== bot.symbol.trim().toUpperCase()) {
    throw new Error('Paper bot strategy ownership or instrument does not match its stored strategy.');
  }
  const conditionErrors = validateStrategyConditions(strategy);
  if (conditionErrors.length) throw new Error(`Strategy conditions are invalid: ${conditionErrors.join(' ')}`);
  const candle = candles[candles.length - 1];
  const series = buildStrategySignalSeries(strategy, candles);
  const realizedBefore = bot.realizedPnl ?? 0;

  if (bot.activePosition) {
    const position = bot.activePosition;
    let exit = exitFromRisk(position, candle);
    let reason: 'SL_HIT' | 'TARGET_HIT' | 'SQUARED_OFF' | null = exit?.status || null;
    if (!reason && evaluateStrategyExitSignal(strategy, candles.length - 1, series)) {
      reason = 'SQUARED_OFF';
      exit = null;
    }
    const exitMinute = parseMinute(strategy.backtestConfig?.exitTime || strategy.autoSquareOffTime || '15:15');
    if (!reason && exitMinute != null && istMinuteOfDay(candle.timestamp) >= exitMinute) {
      reason = 'SQUARED_OFF';
      exit = null;
    }
    if (reason) {
      const trade = buildTrade(bot, position, candle, reason, exit?.referencePrice ?? candle.close, strategy, assumptions);
      const newSlCount = bot.reentriesAfterSl || 0;
      const newTargetCount = bot.reentriesAfterTarget || 0;
      const canReenter = bot.status === 'active' && reentryAvailable(strategy, reason, reason === 'SL_HIT' ? newSlCount : newTargetCount);
      const slCount = reason === 'SL_HIT' && canReenter ? newSlCount + 1 : newSlCount;
      const targetCount = reason === 'TARGET_HIT' && canReenter ? newTargetCount + 1 : newTargetCount;
      const realizedPnl = Number((realizedBefore + trade.netPnl).toFixed(2));
      const nextBot: PaperBot = {
        ...bot,
        status: bot.status === 'paused' ? 'paused' : reason === 'SQUARED_OFF' || !canReenter ? 'stopped' : 'active',
        activePosition: undefined,
        realizedPnl,
        currentPnl: realizedPnl,
        currentPnlPercent: bot.allocatedCapital > 0 ? Number((realizedPnl / bot.allocatedCapital * 100).toFixed(2)) : 0,
        tradesCount: bot.tradesCount + 1,
        winCount: bot.winCount + (trade.netPnl > 0 ? 1 : 0),
        reentriesAfterSl: slCount,
        reentriesAfterTarget: targetCount,
        runtimeUpdatedAt: candle.timestamp,
        orderSequenceLog: [...(bot.orderSequenceLog || []), `${reason} ${trade.exitTime} · ${trade.netPnl.toFixed(2)} net`].slice(-40),
      };
      return { bot: nextBot, trade, event: reason };
    }

    let stopLoss = position.stopLoss;
    let bestPrice = position.bestPrice ?? position.entryPrice;
    const trailingPercent = Math.max(0, strategy.trailingStopLossPercent || 0);
    if (trailingPercent > 0) {
      if (position.side === 'BUY') {
        bestPrice = Math.max(bestPrice, candle.high);
        const trailingStop = Number((bestPrice * (1 - trailingPercent / 100)).toFixed(2));
        stopLoss = stopLoss > 0 ? Math.max(stopLoss, trailingStop) : trailingStop;
      } else {
        bestPrice = Math.min(bestPrice, candle.low);
        const trailingStop = Number((bestPrice * (1 + trailingPercent / 100)).toFixed(2));
        stopLoss = stopLoss > 0 ? Math.min(stopLoss, trailingStop) : trailingStop;
      }
    }
    const grossOpenPnl = Number(((position.side === 'BUY' ? candle.close - position.entryPrice : position.entryPrice - candle.close) * position.quantity).toFixed(2));
    const currentPnl = Number((realizedBefore + grossOpenPnl).toFixed(2));
    return {
      bot: {
        ...bot,
        activePosition: { ...position, currentPrice: candle.close, stopLoss, bestPrice },
        currentPnl,
        currentPnlPercent: bot.allocatedCapital > 0 ? Number((currentPnl / bot.allocatedCapital * 100).toFixed(2)) : 0,
        runtimeUpdatedAt: candle.timestamp,
      },
    };
  }

  if (bot.status !== 'active') return { bot };

  const minute = istMinuteOfDay(candle.timestamp);
  const exitMinute = parseMinute(strategy.backtestConfig?.exitTime || strategy.autoSquareOffTime || '15:15');
  const entryMinute = parseMinute(strategy.backtestConfig?.entryTime || strategy.promptMeta?.entryTime || '09:15') ?? 555;
  const noEntryAfterMinute = strategy.backtestConfig?.noReentryAfterEnabled
    ? parseMinute(strategy.backtestConfig.noReentryAfterTime)
    : null;
  const stopMonitoringMinute = strategy.backtestConfig?.stopMonitoringAfterEnabled
    ? parseMinute(strategy.backtestConfig.stopMonitoringAfterTime)
    : null;
  if (minute < entryMinute || minute < 555 || minute >= 930 || (exitMinute != null && minute >= exitMinute) ||
      (noEntryAfterMinute != null && bot.tradesCount > 0 && minute >= noEntryAfterMinute) ||
      (stopMonitoringMinute != null && minute > stopMonitoringMinute)) return { bot };
  const signal = evaluateStrategyEntrySignal(strategy, candles, candles.length - 1, series);
  if (!signal) return { bot };
  if (signal.ambiguous) return { bot, event: 'AMBIGUOUS_SIGNAL' };
  const quantity = Math.floor(strategy.equityShares || 1);
  if (!Number.isFinite(quantity) || quantity < 1) return { bot, event: 'CAPITAL_REJECTED' };
  const entryPrice = adverseFill(candle.close, signal.side, assumptions);
  if (entryPrice * quantity > bot.allocatedCapital) return { bot, event: 'CAPITAL_REJECTED' };
  const stopPercent = Math.max(0, strategy.stopLossPercent || 0);
  const targetPercent = Math.max(0, strategy.targetPercent || 0);
  const position = {
    side: signal.side,
    entryPrice,
    currentPrice: candle.close,
    quantity,
    stopLoss: stopPercent > 0 ? Number((entryPrice * (signal.side === 'BUY' ? 1 - stopPercent / 100 : 1 + stopPercent / 100)).toFixed(2)) : 0,
    target: targetPercent > 0 ? Number((entryPrice * (signal.side === 'BUY' ? 1 + targetPercent / 100 : 1 - targetPercent / 100)).toFixed(2)) : 0,
    entryTime: formatToIST(candle.timestamp),
    bestPrice: entryPrice,
  } satisfies NonNullable<PaperBot['activePosition']>;
  return {
    bot: {
      ...bot,
      contractDisplay: bot.symbol,
      activePosition: position,
      currentPnl: realizedBefore,
      currentPnlPercent: bot.allocatedCapital > 0 ? Number((realizedBefore / bot.allocatedCapital * 100).toFixed(2)) : 0,
      runtimeUpdatedAt: candle.timestamp,
      orderSequenceLog: [...(bot.orderSequenceLog || []), `PAPER ${signal.side} ${quantity} ${bot.symbol} @ ${entryPrice.toFixed(2)} ${position.entryTime}`].slice(-40),
    },
    event: 'ENTRY',
  };
}

export interface PaperOptionChainSnapshot {
  expiry: string;
  quotes: PaperOptionQuote[];
  updatedAt: string;
}

function paperIstDate(timestamp: number): string {
  const timestampMs = timestamp < 1_000_000_000_000 ? timestamp * 1000 : timestamp;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(timestampMs));
  const fields = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function legRiskLevels(leg: StrategyOptionLeg, entryPrice: number): { stopLoss: number; target: number } {
  const stopValue = Math.max(0, leg.stopLossValue || 0);
  const targetValue = Math.max(0, leg.takeProfitValue || 0);
  let stopLoss = 0;
  let target = 0;
  if (stopValue > 0) {
    stopLoss = leg.stopLossType === 'PERCENT'
      ? entryPrice * (leg.action === 'SELL' ? 1 + stopValue / 100 : 1 - stopValue / 100)
      : leg.stopLossType === 'POINTS'
        ? entryPrice + (leg.action === 'SELL' ? stopValue : -stopValue)
        : stopValue;
  }
  if (targetValue > 0) {
    target = leg.takeProfitType === 'PERCENT'
      ? entryPrice * (leg.action === 'SELL' ? 1 - targetValue / 100 : 1 + targetValue / 100)
      : leg.takeProfitType === 'POINTS'
        ? entryPrice + (leg.action === 'SELL' ? -targetValue : targetValue)
        : targetValue;
  }
  return { stopLoss: Number(Math.max(0, stopLoss).toFixed(2)), target: Number(Math.max(0, target).toFixed(2)) };
}

function optionPositionExited(position: PaperOptionPosition, price: number): 'SL_HIT' | 'TARGET_HIT' | null {
  if (position.action === 'BUY') {
    if (position.stopLoss > 0 && price <= position.stopLoss) return 'SL_HIT';
    if (position.target > 0 && price >= position.target) return 'TARGET_HIT';
  } else {
    if (position.stopLoss > 0 && price >= position.stopLoss) return 'SL_HIT';
    if (position.target > 0 && price <= position.target) return 'TARGET_HIT';
  }
  return null;
}

function quoteForPaperOptionPosition(input: {
  position: PaperOptionPosition;
  strategy: Strategy;
  contracts: DhanOptionContract[];
  chains: PaperOptionChainSnapshot[];
  now: number;
}): { price: number; updatedAt: string } {
  const { position, strategy, contracts, chains, now } = input;
  const contract = contracts.find((item) => item.underlying === strategy.symbol.toUpperCase() &&
    item.expiryDate === position.expiryDate && item.expiryFlag === position.expiryFlag &&
    item.optionType === position.optionType && item.strike === position.strike &&
    item.securityId === position.securityId && item.instrument === 'OPTIDX');
  if (!contract) throw new Error(`The open paper contract ${position.tradingSymbol} is absent from Dhan's current contract master.`);
  const chain = chains.find((item) => item.expiry === position.expiryDate);
  if (!chain) throw new Error(`No Dhan option-chain snapshot is available for open expiry ${position.expiryDate}.`);
  const quoteTime = Date.parse(chain.updatedAt);
  if (!Number.isFinite(quoteTime) || quoteTime > now + 5_000 || now - quoteTime > 30_000) {
    throw new Error(`Dhan option-chain quote for ${position.tradingSymbol} is stale.`);
  }
  const matches = chain.quotes.filter((quote) => quote.securityId === position.securityId &&
    quote.strike === position.strike && quote.optionType === position.optionType &&
    Number.isFinite(quote.lastPrice) && quote.lastPrice > 0);
  if (matches.length !== 1) throw new Error(`A unique Dhan quote is unavailable for open paper contract ${position.tradingSymbol}.`);
  return { price: matches[0].lastPrice, updatedAt: new Date(quoteTime).toISOString() };
}

function optionLegGrossPnl(position: PaperOptionPosition, exitPrice: number): number {
  const points = position.action === 'BUY' ? exitPrice - position.entryPrice : position.entryPrice - exitPrice;
  return Number((points * position.quantity).toFixed(2));
}

function optionLegCharges(position: PaperOptionPosition, exitPrice: number, strategy: Strategy,
  exitTime: string, assumptions: PaperExecutionAssumptions) {
  return calculateIndianCharges({
    segment: 'FNO', isOptions: true,
    buyPrice: position.action === 'BUY' ? position.entryPrice : exitPrice,
    sellPrice: position.action === 'BUY' ? exitPrice : position.entryPrice,
    quantity: position.quantity,
    productType: strategy.productType,
    buyDate: position.action === 'BUY' ? position.entryTime : exitTime,
    sellDate: position.action === 'BUY' ? exitTime : position.entryTime,
    brokeragePerOrder: assumptions.brokeragePerOrder,
  });
}

function buildPaperOptionTrade(input: {
  bot: PaperBot;
  strategy: Strategy;
  positions: PaperOptionPosition[];
  reason: 'SL_HIT' | 'TARGET_HIT' | 'SQUARED_OFF';
  timestamp: number;
  assumptions: PaperExecutionAssumptions;
}): ExecutedTrade {
  const { bot, strategy, positions, reason, timestamp, assumptions } = input;
  const exitTime = formatToIST(timestamp);
  const records = positions.map((position) => {
    const exitPrice = adverseFill(position.currentPrice, position.action === 'BUY' ? 'SELL' : 'BUY', assumptions);
    const charges = optionLegCharges(position, exitPrice, strategy, exitTime, assumptions);
    const grossPnl = optionLegGrossPnl(position, exitPrice);
    return {
      position,
      exitPrice,
      charges,
      grossPnl,
    };
  });
  const sum = (key: 'brokerage' | 'stt' | 'exchangeTurnoverCharges' | 'gst' | 'sebiCharges' | 'stampDuty' | 'totalCharges') =>
    Number(records.reduce((total, record) => total + record.charges[key], 0).toFixed(2));
  const breakdown = {
    brokerage: sum('brokerage'), stt: sum('stt'), exchangeTurnoverCharges: sum('exchangeTurnoverCharges'),
    gst: sum('gst'), sebiCharges: sum('sebiCharges'), stampDuty: sum('stampDuty'), totalCharges: sum('totalCharges'),
    scheduleId: [...new Set(records.map((record) => record.charges.scheduleId).filter(Boolean))].join('+'),
    usesEstimatedLegacyExchangeRates: records.some((record) => record.charges.usesEstimatedLegacyExchangeRates),
  };
  const grossPnl = Number(records.reduce((total, record) => total + record.grossPnl, 0).toFixed(2));
  const quantity = records.reduce((total, record) => total + record.position.quantity, 0);
  const weightedEntry = quantity ? records.reduce((total, record) => total + record.position.entryPrice * record.position.quantity, 0) / quantity : 0;
  const weightedExit = quantity ? records.reduce((total, record) => total + record.exitPrice * record.position.quantity, 0) / quantity : 0;
  return {
    id: `paper-${bot.id}-${timestamp}`,
    botId: bot.id,
    strategyName: bot.strategyName,
    segment: 'FNO',
    symbol: bot.symbol,
    contractDisplay: positions.map((position) => position.tradingSymbol).join(' + ').slice(0, 240),
    side: positions[0]?.action || 'BUY',
    entryPrice: Number(weightedEntry.toFixed(2)),
    exitPrice: Number(weightedExit.toFixed(2)),
    quantity,
    grossPnl,
    brokerageAndTaxes: breakdown.totalCharges,
    netPnl: Number((grossPnl - breakdown.totalCharges).toFixed(2)),
    chargeBreakdown: breakdown,
    entryTime: positions[0]?.entryTime || exitTime,
    exitTime,
    status: reason,
    optionLegs: records.map(({ position, exitPrice, charges, grossPnl }) => ({
      legId: position.legId,
      contract: position.tradingSymbol,
      action: position.action,
      quantity: position.quantity,
      optionType: position.optionType,
      strike: position.strike,
      expiryDate: position.expiryDate,
      entryReferencePrice: position.entryPrice,
      exitReferencePrice: position.currentPrice,
      entryPrice: position.entryPrice,
      exitPrice,
      grossPnl,
      charges: charges.totalCharges,
      chargeBreakdown: {
        brokerage: charges.brokerage,
        stt: charges.stt,
        exchangeTurnoverCharges: charges.exchangeTurnoverCharges,
        gst: charges.gst,
        sebiCharges: charges.sebiCharges,
        stampDuty: charges.stampDuty,
        totalCharges: charges.totalCharges,
        scheduleId: charges.scheduleId,
        usesEstimatedLegacyExchangeRates: charges.usesEstimatedLegacyExchangeRates,
      },
    })),
  };
}

function rollupOptionOpenPnl(positions: PaperOptionPosition[], strategy: Strategy, timestamp: number,
  assumptions: PaperExecutionAssumptions): number {
  const markTime = formatToIST(timestamp);
  return Number(positions.reduce((total, position) => {
    const exitPrice = adverseFill(position.currentPrice, position.action === 'BUY' ? 'SELL' : 'BUY', assumptions);
    const gross = optionLegGrossPnl(position, exitPrice);
    const charges = optionLegCharges(position, exitPrice, strategy, markTime, assumptions);
    return total + gross - charges.totalCharges;
  }, 0).toFixed(2));
}

function updatePaperOptionPosition(position: PaperOptionPosition, price: number, updatedAt: string,
  leg: StrategyOptionLeg | undefined): PaperOptionPosition {
  const trailing = leg
    ? advanceOptionLegTrailingStop({
        leg, entryPrice: position.entryPrice, previousBestPrice: position.bestPrice ?? position.entryPrice,
        previousStopLoss: position.stopLoss, observedPrice: price,
      })
    : { bestPrice: position.bestPrice ?? position.entryPrice, stopLoss: position.stopLoss };
  const stopLoss = trailing.stopLoss;
  const bestPrice = trailing.bestPrice;
  return { ...position, currentPrice: price, quoteUpdatedAt: updatedAt, stopLoss: Math.max(0, Number(stopLoss.toFixed(2))), bestPrice };
}

/** Run one F&O paper tick using only fresh, exact current Dhan contracts and option-chain prices. */
export function processPaperOptionStrategySnapshot(input: {
  bot: PaperBot;
  strategy: Strategy;
  candles: Candle[];
  newCandle?: Candle;
  spot: number;
  contracts: DhanOptionContract[];
  chains: PaperOptionChainSnapshot[];
  now: number;
  assumptions: PaperExecutionAssumptions;
}): PaperCandleResult {
  const { bot, strategy, candles, spot, contracts, chains, now, assumptions } = input;
  if (bot.executionMode !== 'PAPER') throw new Error('The paper engine refuses non-paper bots.');
  if (strategy.segment !== 'FNO' || bot.segment !== 'FNO') throw new Error('The option paper engine accepts only F&O strategies.');
  if (bot.activePosition) throw new Error('This F&O bot has a legacy single-price position without an exact option contract; it has been paused to prevent duplicate or synthetic fills.');
  if (bot.status === 'stopped' && !(bot.activeOptionPositions?.length)) return { bot };
  const issues = validatePaperStrategyData(strategy);
  if (issues.length) throw new Error(issues.join(' '));
  if (strategy.id !== bot.strategyId || strategy.symbol.trim().toUpperCase() !== bot.symbol.trim().toUpperCase()) {
    throw new Error('Paper bot strategy ownership or instrument does not match its stored strategy.');
  }
  if (!Number.isFinite(spot) || spot <= 0 || !Number.isFinite(now) || now <= 0) throw new Error('A verified underlying spot quote and timestamp are required.');
  const conditionErrors = validateStrategyConditions(strategy);
  if (conditionErrors.length) throw new Error(`Strategy conditions are invalid: ${conditionErrors.join(' ')}`);
  const legs = strategy.multiLegs || [];
  const legById = new Map(legs.map((leg) => [leg.id, leg]));
  let latestCandle = input.newCandle;
  if (latestCandle && !validCandle(latestCandle)) latestCandle = undefined;

  let positions = bot.activeOptionPositions || [];
  if (positions.length) {
    positions = positions.map((position) => {
      const quote = quoteForPaperOptionPosition({ position, strategy, contracts, chains, now });
      return updatePaperOptionPosition(position, quote.price, quote.updatedAt, legById.get(position.legId));
    });
    const openPnl = rollupOptionOpenPnl(positions, strategy, now, assumptions);
    const params = strategy.backtestConfig;
    const peakOpenPnl = Math.max(bot.openPnlPeak || 0, openPnl);
    const killSquareOffPending = (bot.orderSequenceLog || []).some((line) =>
      line.includes('open option basket remains under exit monitoring')
    );
    let exitReason: 'SL_HIT' | 'TARGET_HIT' | 'SQUARED_OFF' | null = null;
    if (positions.some((position) => optionPositionExited(position, position.currentPrice) === 'SL_HIT')) exitReason = 'SL_HIT';
    else if (positions.some((position) => optionPositionExited(position, position.currentPrice) === 'TARGET_HIT')) exitReason = 'TARGET_HIT';
    if (!exitReason && params?.overallStopLoss?.enabled && params.overallStopLoss.value > 0) {
      const limit = params.overallStopLoss.type === 'PERCENT'
        ? bot.allocatedCapital * params.overallStopLoss.value / 100
        : params.overallStopLoss.value;
      if (openPnl <= -limit) exitReason = 'SL_HIT';
    }
    if (!exitReason && params?.overallTarget?.enabled && params.overallTarget.value > 0) {
      const limit = params.overallTarget.type === 'PERCENT'
        ? bot.allocatedCapital * params.overallTarget.value / 100
        : params.overallTarget.value;
      if (openPnl >= limit) exitReason = 'TARGET_HIT';
    }
    const trailing = params?.trailingOptions;
    if (!exitReason && trailing?.enabled && trailing.ifProfitReaches > 0 && peakOpenPnl >= trailing.ifProfitReaches) {
      let floor = trailing.lockProfit;
      if (trailing.mode === 'LOCK_AND_TRAIL' && trailing.increaseProfitBy > 0 && trailing.trailBy > 0) {
        floor += Math.floor((peakOpenPnl - trailing.ifProfitReaches) / trailing.increaseProfitBy) * trailing.trailBy;
      }
      if (openPnl <= floor) exitReason = 'TARGET_HIT';
    }
    const adjustment = strategy.adjustmentRules?.[0];
    let adjustmentTriggered = false;
    if (!exitReason && adjustment) {
      adjustmentTriggered = adjustment.triggerType === 'ANY_LEG_PRICE_REACHED'
        ? positions.some((position) => position.currentPrice >= adjustment.triggerValue)
        : adjustment.triggerType === 'PORTFOLIO_MTM_LOSS'
          ? openPnl <= -adjustment.triggerValue
          : adjustment.triggerType === 'PORTFOLIO_MTM_PROFIT'
            ? openPnl >= adjustment.triggerValue
            : false;
      if (adjustmentTriggered) exitReason = 'SQUARED_OFF';
    }
    if (!exitReason && latestCandle && evaluateStrategyExitSignal(strategy, candles.length - 1, buildStrategySignalSeries(strategy, candles))) {
      exitReason = 'SQUARED_OFF';
    }
    if (!exitReason && killSquareOffPending) exitReason = 'SQUARED_OFF';
    const exitMinute = parseMinute(params?.exitTime || strategy.autoSquareOffTime || '15:15');
    if (!exitReason && exitMinute != null && istMinuteOfDay(now) >= exitMinute) exitReason = 'SQUARED_OFF';
    if (exitReason) {
      const trade = buildPaperOptionTrade({ bot, strategy, positions, reason: exitReason, timestamp: now, assumptions });
      const realizedPnl = Number(((bot.realizedPnl || 0) + trade.netPnl).toFixed(2));
      const currentCount = exitReason === 'SL_HIT' ? bot.reentriesAfterSl || 0 : bot.reentriesAfterTarget || 0;
      const adjustmentRepeatLimit = adjustment?.maxRepeats ?? (adjustment?.continuousRepeat ? 99 : 1);
      const canReenterAfterAdjustment = adjustmentTriggered && adjustment?.actionOnTrigger === 'SQUARE_OFF_ALL_AND_REENTER' &&
        adjustment.reEntryMode === 'ASAP_SAME_RULE' && (bot.adjustmentReentries || 0) < adjustmentRepeatLimit;
      const canReenter = bot.status === 'active' && (adjustmentTriggered
        ? canReenterAfterAdjustment
        : reentryAvailable(strategy, exitReason, currentCount));
      const nextBot: PaperBot = {
        ...bot,
        status: killSquareOffPending ? 'stopped' : bot.status === 'paused' ? 'paused' :
          (exitReason === 'SQUARED_OFF' && !adjustmentTriggered) || !canReenter ? 'stopped' : 'active',
        activeOptionPositions: undefined,
        openPnlPeak: undefined,
        realizedPnl,
        currentPnl: realizedPnl,
        currentPnlPercent: bot.allocatedCapital > 0 ? Number((realizedPnl / bot.allocatedCapital * 100).toFixed(2)) : 0,
        tradesCount: bot.tradesCount + 1,
        winCount: bot.winCount + (trade.netPnl > 0 ? 1 : 0),
        ...(exitReason === 'SL_HIT' && canReenter ? { reentriesAfterSl: currentCount + 1 } : {}),
        ...(exitReason === 'TARGET_HIT' && canReenter ? { reentriesAfterTarget: currentCount + 1 } : {}),
        adjustmentReentries: (bot.adjustmentReentries || 0) + (canReenterAfterAdjustment ? 1 : 0),
        pendingAdjustmentReentry: canReenterAfterAdjustment,
        runtimeUpdatedAt: now,
        ...(latestCandle ? { lastProcessedCandleAt: latestCandle.timestamp } : {}),
        orderSequenceLog: [...(bot.orderSequenceLog || []), `${exitReason} ${trade.exitTime} · ${trade.netPnl.toFixed(2)} net`].slice(-40),
      };
      return { bot: nextBot, trade, event: exitReason };
    }
    return {
      bot: {
        ...bot,
        activeOptionPositions: positions,
        openPnlPeak: peakOpenPnl,
        currentPnl: Number(((bot.realizedPnl || 0) + openPnl).toFixed(2)),
        currentPnlPercent: bot.allocatedCapital > 0 ? Number((((bot.realizedPnl || 0) + openPnl) / bot.allocatedCapital * 100).toFixed(2)) : 0,
        runtimeUpdatedAt: now,
        ...(latestCandle ? { lastProcessedCandleAt: latestCandle.timestamp } : {}),
      },
    };
  }

  if (bot.status !== 'active' || !latestCandle || !candles.length || latestCandle.timestamp <= (bot.lastProcessedCandleAt || 0)) return { bot };
  const minute = istMinuteOfDay(latestCandle.timestamp);
  const entryMinute = parseMinute(strategy.backtestConfig?.entryTime || strategy.promptMeta?.entryTime || '09:15') ?? 555;
  const exitMinute = parseMinute(strategy.backtestConfig?.exitTime || strategy.autoSquareOffTime || '15:15');
  const noEntryAfterMinute = strategy.backtestConfig?.noReentryAfterEnabled ? parseMinute(strategy.backtestConfig.noReentryAfterTime) : null;
  const stopMonitoringMinute = strategy.backtestConfig?.stopMonitoringAfterEnabled ? parseMinute(strategy.backtestConfig.stopMonitoringAfterTime) : null;
  const nextBot = { ...bot, lastProcessedCandleAt: latestCandle.timestamp, runtimeUpdatedAt: now };
  if (minute < entryMinute || minute < 555 || minute >= 930 || (exitMinute != null && minute >= exitMinute) ||
      (noEntryAfterMinute != null && bot.tradesCount > 0 && minute >= noEntryAfterMinute) ||
      (stopMonitoringMinute != null && minute > stopMonitoringMinute)) return { bot: nextBot };
  const series = buildStrategySignalSeries(strategy, candles);
  const signal = evaluateStrategyEntrySignal(strategy, candles, candles.length - 1, series);
  const isAdjustmentReentry = bot.pendingAdjustmentReentry === true;
  if (!signal && !isAdjustmentReentry) return { bot: nextBot };
  if (signal?.ambiguous && !isAdjustmentReentry) return { bot: nextBot, event: 'AMBIGUOUS_SIGNAL' };
  const sessionDate = paperIstDate(latestCandle.timestamp);
  const resolved = legs.map((leg) => {
    const expiry = paperOptionLegExpiry(leg, sessionDate, contracts);
    const chain = chains.find((item) => item.expiry === expiry);
    if (!chain) throw new Error(`No fresh Dhan option-chain snapshot is available for the selected ${expiry} expiry.`);
    const contract = resolvePaperOptionLeg({
      symbol: strategy.symbol, leg, sessionDate, spot, contracts, chainExpiry: chain.expiry,
      quotes: chain.quotes, quoteUpdatedAt: chain.updatedAt, now,
    });
    const entryPrice = adverseFill(contract.quotePrice, contract.action, assumptions);
    const risk = legRiskLevels(leg, entryPrice);
    return {
      legId: contract.legId,
      action: contract.action,
      optionType: contract.optionType,
      expiryFlag: contract.expiryFlag,
      securityId: contract.securityId,
      exchangeSegment: contract.exchangeSegment,
      tradingSymbol: contract.tradingSymbol,
      expiryDate: contract.expiryDate,
      strike: contract.strike,
      quantity: contract.quantity,
      entryPrice,
      currentPrice: contract.quotePrice,
      stopLoss: risk.stopLoss,
      target: risk.target,
      bestPrice: entryPrice,
      entryTime: formatToIST(now),
      quoteUpdatedAt: contract.quoteUpdatedAt,
    } satisfies PaperOptionPosition;
  });
  if (resolved.some((position) => position.action === 'BUY') &&
      resolved.filter((position) => position.action === 'BUY').reduce((sum, position) => sum + position.entryPrice * position.quantity, 0) > bot.allocatedCapital) {
    return { bot: nextBot, event: 'CAPITAL_REJECTED' };
  }
  const contractDisplay = resolved.map((position) => position.tradingSymbol).join(' + ').slice(0, 240);
  return {
    bot: {
      ...nextBot,
      pendingAdjustmentReentry: false,
      contractDisplay,
      activeOptionPositions: resolved,
      openPnlPeak: 0,
      currentPnl: bot.realizedPnl || 0,
      currentPnlPercent: bot.allocatedCapital > 0 ? Number(((bot.realizedPnl || 0) / bot.allocatedCapital * 100).toFixed(2)) : 0,
      orderSequenceLog: [...(bot.orderSequenceLog || []), `PAPER FNO ${resolved.length} leg(s) ${signal?.ruleIds.join(',') || (isAdjustmentReentry ? 'adjustment re-entry' : 'strategy signal')} @ ${formatToIST(now)}`].slice(-40),
    },
    event: 'ENTRY',
  };
}

/** Close an open option basket using its last fresh paper quote marks; no broker adapter is involved. */
export function squareOffPaperOptionPositionsAtLastMark(input: {
  bot: PaperBot;
  strategy: Strategy;
  timestamp: number;
  assumptions: PaperExecutionAssumptions;
  auditLabel?: string;
  maxMarkAgeMs?: number;
}): PaperCandleResult {
  const { bot, strategy, timestamp, assumptions } = input;
  const positions = bot.activeOptionPositions || [];
  if (!positions.length) return { bot };
  if (bot.executionMode !== 'PAPER' || bot.segment !== 'FNO' || strategy.segment !== 'FNO') {
    throw new Error('Only an open F&O paper basket can use option paper square-off.');
  }
  const maxAge = input.maxMarkAgeMs ?? 30_000;
  for (const position of positions) {
    const quoteAt = Date.parse(position.quoteUpdatedAt);
    if (!Number.isFinite(quoteAt) || quoteAt > timestamp + 5_000 || timestamp - quoteAt > maxAge) {
      throw new Error(`The last option quote for ${position.tradingSymbol} is stale; refresh market data before paper square-off.`);
    }
  }
  const trade = buildPaperOptionTrade({ bot, strategy, positions, reason: 'SQUARED_OFF', timestamp, assumptions });
  const realizedPnl = Number(((bot.realizedPnl || 0) + trade.netPnl).toFixed(2));
  const audit = input.auditLabel ? `${input.auditLabel} · ` : '';
  return {
    bot: {
      ...bot,
      status: 'paused',
      activeOptionPositions: undefined,
      openPnlPeak: undefined,
      realizedPnl,
      currentPnl: realizedPnl,
      currentPnlPercent: bot.allocatedCapital > 0 ? Number((realizedPnl / bot.allocatedCapital * 100).toFixed(2)) : 0,
      tradesCount: bot.tradesCount + 1,
      winCount: bot.winCount + (trade.netPnl > 0 ? 1 : 0),
      runtimeUpdatedAt: timestamp,
      orderSequenceLog: [...(bot.orderSequenceLog || []), `${audit}SQUARED_OFF ${trade.exitTime} · ${trade.netPnl.toFixed(2)} net`].slice(-40),
    },
    trade,
    event: 'SQUARED_OFF',
  };
}
