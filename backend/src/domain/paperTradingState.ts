import type { AuthUser } from './authService';
import type { ExecutedTrade, PaperBot } from '../types/trading';

export interface NormalizedPaperTradingPayload {
  bots: PaperBot[];
  tradeHistory: ExecutedTrade[];
}

export function evaluatePaperPositionExit(
  position: { side: 'BUY' | 'SELL'; stopLoss: number; target: number },
  currentPrice: number
): 'SL_HIT' | 'TARGET_HIT' | null {
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) return null;
  const stopHit = position.stopLoss > 0 && (position.side === 'BUY' ? currentPrice <= position.stopLoss : currentPrice >= position.stopLoss);
  if (stopHit) return 'SL_HIT';
  const targetHit = position.target > 0 && (position.side === 'BUY' ? currentPrice >= position.target : currentPrice <= position.target);
  return targetHit ? 'TARGET_HIT' : null;
}

function record(value: unknown): value is Record<string, any> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function text(value: unknown, name: string, max = 240): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > max) throw new Error(`Invalid ${name}.`);
  return value;
}

function finiteNumber(value: unknown, name: string, min = -1_000_000_000_000): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > 1_000_000_000_000) throw new Error(`Invalid ${name}.`);
  return value;
}

function sanitizeChargeBreakdown(value: unknown, label: string) {
  if (!record(value)) return undefined;
  return {
    brokerage: finiteNumber(value.brokerage, `${label} brokerage`, 0),
    stt: finiteNumber(value.stt, `${label} STT`, 0),
    exchangeTurnoverCharges: finiteNumber(value.exchangeTurnoverCharges, `${label} exchange charges`, 0),
    gst: finiteNumber(value.gst, `${label} GST`, 0),
    sebiCharges: finiteNumber(value.sebiCharges, `${label} SEBI charges`, 0),
    stampDuty: finiteNumber(value.stampDuty, `${label} stamp duty`, 0),
    totalCharges: finiteNumber(value.totalCharges, `${label} total charges`, 0),
    scheduleId: typeof value.scheduleId === 'string' ? value.scheduleId.slice(0, 160) : undefined,
    usesEstimatedLegacyExchangeRates: value.usesEstimatedLegacyExchangeRates === true,
  };
}

function sanitizePaperBot(value: unknown, user: AuthUser): PaperBot {
  if (!record(value)) throw new Error('Invalid paper bot entry.');
  if (value.executionMode === 'LIVE_BROKER') throw new Error('Live broker bots cannot be stored as paper state.');
  if (!['active', 'paused', 'stopped'].includes(value.status)) throw new Error('Invalid paper bot status.');
  if (!['EQUITY', 'FNO'].includes(value.segment)) throw new Error('Invalid paper bot market segment.');
  if (value.activePosition !== undefined && value.activePosition !== null && !record(value.activePosition)) throw new Error('Invalid paper position.');
  let activePosition: PaperBot['activePosition'];
  if (record(value.activePosition)) {
    const position = value.activePosition;
    if (!['BUY', 'SELL'].includes(position.side)) throw new Error('Invalid paper position side.');
    activePosition = {
      side: position.side,
      entryPrice: finiteNumber(position.entryPrice, 'entry price', 0),
      currentPrice: finiteNumber(position.currentPrice, 'current price', 0),
      quantity: finiteNumber(position.quantity, 'position quantity', 1),
      stopLoss: finiteNumber(position.stopLoss, 'position stop loss', 0),
      target: finiteNumber(position.target, 'position target', 0),
      entryTime: text(position.entryTime, 'position entry time', 80),
      ...(position.bestPrice === undefined ? {} : { bestPrice: finiteNumber(position.bestPrice, 'position best price', 0) }),
    };
  }
  let activeOptionPositions: PaperBot['activeOptionPositions'];
  if (value.activeOptionPositions !== undefined) {
    if (!Array.isArray(value.activeOptionPositions) || value.activeOptionPositions.length > 20) throw new Error('Invalid paper option positions.');
    activeOptionPositions = value.activeOptionPositions.map((candidate: unknown) => {
      if (!record(candidate) || !['BUY', 'SELL'].includes(candidate.action) || !['CE', 'PE'].includes(candidate.optionType) ||
          !['W', 'M'].includes(candidate.expiryFlag) || !/^[0-9]{1,20}$/.test(String(candidate.securityId || '')) ||
          !['NSE_FNO', 'BSE_FNO'].includes(String(candidate.exchangeSegment)) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(String(candidate.expiryDate || '')) ||
          !Number.isFinite(Date.parse(`${candidate.expiryDate}T00:00:00Z`)) ||
          !Number.isFinite(Date.parse(String(candidate.quoteUpdatedAt || '')))) throw new Error('Invalid paper option position.');
      if (!Number.isSafeInteger(candidate.quantity)) throw new Error('Invalid paper option position quantity.');
      return {
        legId: text(candidate.legId, 'paper option leg ID', 128),
        action: candidate.action,
        optionType: candidate.optionType,
        expiryFlag: candidate.expiryFlag,
        securityId: String(candidate.securityId),
        exchangeSegment: text(candidate.exchangeSegment, 'paper option exchange segment', 40),
        tradingSymbol: text(candidate.tradingSymbol, 'paper option trading symbol', 120),
        expiryDate: text(candidate.expiryDate, 'paper option expiry', 10),
        strike: finiteNumber(candidate.strike, 'paper option strike', 0.01),
        quantity: finiteNumber(candidate.quantity, 'paper option quantity', 1),
        entryPrice: finiteNumber(candidate.entryPrice, 'paper option entry price', 0.01),
        currentPrice: finiteNumber(candidate.currentPrice, 'paper option current price', 0.01),
        stopLoss: finiteNumber(candidate.stopLoss, 'paper option stop loss', 0),
        target: finiteNumber(candidate.target, 'paper option target', 0),
        ...(candidate.bestPrice === undefined ? {} : { bestPrice: finiteNumber(candidate.bestPrice, 'paper option best price', 0.01) }),
        entryTime: text(candidate.entryTime, 'paper option entry time', 80),
        quoteUpdatedAt: text(candidate.quoteUpdatedAt, 'paper option quote timestamp', 40),
      };
    });
  }
  if (activeOptionPositions?.length && (value.segment !== 'FNO' || activePosition)) {
    throw new Error('Paper option baskets require an F&O bot without a legacy single position.');
  }
  const orderSequenceLog = Array.isArray(value.orderSequenceLog)
    ? value.orderSequenceLog.filter((item: unknown) => typeof item === 'string').slice(0, 40).map((item: string) => item.slice(0, 300))
    : undefined;
  return {
    id: text(value.id, 'paper bot ID', 128),
    strategyId: text(value.strategyId, 'strategy ID', 128),
    strategyName: text(value.strategyName, 'strategy name'),
    userId: user.id,
    userName: user.name,
    segment: value.segment,
    symbol: text(value.symbol, 'symbol', 40),
    contractDisplay: text(value.contractDisplay, 'contract', 240),
    status: value.status,
    executionMode: 'PAPER',
    orderSequenceLog,
    killedIndividually: value.killedIndividually === true,
    killedAt: typeof value.killedAt === 'string' ? value.killedAt.slice(0, 80) : undefined,
    allocatedCapital: finiteNumber(value.allocatedCapital, 'allocated capital', 0),
    requiredMargin: value.requiredMargin === undefined ? undefined : finiteNumber(value.requiredMargin, 'required margin', 0),
    realizedPnl: value.realizedPnl === undefined ? 0 : finiteNumber(value.realizedPnl, 'realized P&L'),
    openPnlPeak: value.openPnlPeak === undefined ? undefined : finiteNumber(value.openPnlPeak, 'open P&L peak'),
    runtimeUpdatedAt: value.runtimeUpdatedAt === undefined ? 0 : finiteNumber(value.runtimeUpdatedAt, 'runtime update timestamp', 0),
    lastProcessedCandleAt: value.lastProcessedCandleAt === undefined ? 0 : finiteNumber(value.lastProcessedCandleAt, 'last processed candle timestamp', 0),
    controlUpdatedAt: value.controlUpdatedAt === undefined ? 0 : finiteNumber(value.controlUpdatedAt, 'control update timestamp', 0),
    reentriesAfterSl: value.reentriesAfterSl === undefined ? 0 : finiteNumber(value.reentriesAfterSl, 'SL re-entry count', 0),
    reentriesAfterTarget: value.reentriesAfterTarget === undefined ? 0 : finiteNumber(value.reentriesAfterTarget, 'target re-entry count', 0),
    adjustmentReentries: value.adjustmentReentries === undefined ? 0 : finiteNumber(value.adjustmentReentries, 'adjustment re-entry count', 0),
    pendingAdjustmentReentry: value.pendingAdjustmentReentry === true,
    currentPnl: finiteNumber(value.currentPnl, 'current P&L'),
    currentPnlPercent: finiteNumber(value.currentPnlPercent, 'current P&L percent'),
    tradesCount: finiteNumber(value.tradesCount, 'trade count', 0),
    winCount: finiteNumber(value.winCount, 'win count', 0),
    activePosition,
    activeOptionPositions,
    createdAt: text(value.createdAt, 'creation time', 80),
  };
}

function sanitizeTrade(value: unknown): ExecutedTrade {
  if (!record(value)) throw new Error('Invalid paper trade entry.');
  if (!['TARGET_HIT', 'SL_HIT', 'SQUARED_OFF'].includes(value.status)) throw new Error('Invalid paper trade status.');
  if (!['BUY', 'SELL'].includes(value.side)) throw new Error('Invalid paper trade side.');
  if (!['EQUITY', 'FNO'].includes(value.segment)) throw new Error('Invalid paper trade market segment.');
  return {
    id: text(value.id, 'trade ID', 128),
    botId: text(value.botId, 'trade bot ID', 128),
    strategyName: text(value.strategyName, 'trade strategy name'),
    segment: value.segment,
    symbol: text(value.symbol, 'trade symbol', 40),
    contractDisplay: text(value.contractDisplay, 'trade contract'),
    side: value.side,
    entryPrice: finiteNumber(value.entryPrice, 'trade entry price', 0),
    exitPrice: finiteNumber(value.exitPrice, 'trade exit price', 0),
    quantity: finiteNumber(value.quantity, 'trade quantity', 1),
    grossPnl: finiteNumber(value.grossPnl, 'trade gross P&L'),
    brokerageAndTaxes: finiteNumber(value.brokerageAndTaxes, 'trade charges', 0),
    netPnl: finiteNumber(value.netPnl, 'trade net P&L'),
    entryTime: text(value.entryTime, 'trade entry time', 80),
    exitTime: text(value.exitTime, 'trade exit time', 80),
    status: value.status,
    ...(sanitizeChargeBreakdown(value.chargeBreakdown, 'trade') ? { chargeBreakdown: sanitizeChargeBreakdown(value.chargeBreakdown, 'trade') } : {}),
    ...(Array.isArray(value.optionLegs) ? {
      optionLegs: value.optionLegs.slice(0, 20).map((candidate: unknown) => {
        if (!record(candidate) || !['BUY', 'SELL'].includes(candidate.action)) throw new Error('Invalid paper option trade leg.');
        if (candidate.optionType !== undefined && !['CE', 'PE', 'FUT'].includes(candidate.optionType)) throw new Error('Invalid paper option trade leg type.');
        return {
          legId: text(candidate.legId, 'paper trade leg ID', 128),
          contract: text(candidate.contract, 'paper trade contract', 240),
          ...(candidate.exitContract === undefined ? {} : { exitContract: text(candidate.exitContract, 'paper trade exit contract', 240) }),
          action: candidate.action,
          quantity: finiteNumber(candidate.quantity, 'paper trade leg quantity', 1),
          ...(candidate.optionType === undefined ? {} : { optionType: candidate.optionType }),
          ...(candidate.strike === undefined ? {} : { strike: finiteNumber(candidate.strike, 'paper trade leg strike', 0.01) }),
          ...(candidate.expiryDate === undefined ? {} : { expiryDate: text(candidate.expiryDate, 'paper trade leg expiry', 10) }),
          ...(candidate.entryReferencePrice === undefined ? {} : { entryReferencePrice: finiteNumber(candidate.entryReferencePrice, 'paper trade entry reference', 0) }),
          ...(candidate.exitReferencePrice === undefined ? {} : { exitReferencePrice: finiteNumber(candidate.exitReferencePrice, 'paper trade exit reference', 0) }),
          entryPrice: finiteNumber(candidate.entryPrice, 'paper trade leg entry price', 0),
          exitPrice: finiteNumber(candidate.exitPrice, 'paper trade leg exit price', 0),
          grossPnl: finiteNumber(candidate.grossPnl, 'paper trade leg gross P&L'),
          charges: finiteNumber(candidate.charges, 'paper trade leg charges', 0),
          ...(sanitizeChargeBreakdown(candidate.chargeBreakdown, 'trade leg')
            ? { chargeBreakdown: sanitizeChargeBreakdown(candidate.chargeBreakdown, 'trade leg') } : {}),
        };
      }),
    } : {}),
  };
}

export function normalizePaperTradingPayload(value: unknown, user: AuthUser): NormalizedPaperTradingPayload {
  if (!record(value) || !Array.isArray(value.bots) || !Array.isArray(value.tradeHistory)) {
    throw new Error('Paper state must include bot and trade arrays.');
  }
  if (value.bots.length > 100 || value.tradeHistory.length > 5000) throw new Error('Paper state exceeds the 100 bot or 5,000 trade limit.');
  return {
    bots: value.bots.map((bot: unknown) => sanitizePaperBot(bot, user)),
    tradeHistory: value.tradeHistory.map(sanitizeTrade),
  };
}

export function mergePaperRuntimeState(
  incoming: NormalizedPaperTradingPayload,
  current: { bots: PaperBot[]; tradeHistory: ExecutedTrade[] } | null
): NormalizedPaperTradingPayload {
  if (!current) return incoming;
  const currentById = new Map(current.bots.map((bot) => [bot.id, bot]));
  const bots = incoming.bots.map((bot) => {
    const runtime = currentById.get(bot.id);
    if (!runtime || (runtime.runtimeUpdatedAt || 0) <= (bot.runtimeUpdatedAt || 0)) return bot;
    const userControlIsNewer = (bot.controlUpdatedAt || 0) > (runtime.runtimeUpdatedAt || 0);
    return {
      ...bot,
      status: userControlIsNewer ? bot.status : runtime.status,
      activePosition: runtime.activePosition,
      activeOptionPositions: runtime.activeOptionPositions,
      contractDisplay: runtime.contractDisplay,
      currentPnl: runtime.currentPnl,
      currentPnlPercent: runtime.currentPnlPercent,
      realizedPnl: runtime.realizedPnl,
      openPnlPeak: runtime.openPnlPeak,
      tradesCount: runtime.tradesCount,
      winCount: runtime.winCount,
      runtimeUpdatedAt: runtime.runtimeUpdatedAt,
      lastProcessedCandleAt: runtime.lastProcessedCandleAt,
      controlUpdatedAt: Math.max(bot.controlUpdatedAt || 0, runtime.controlUpdatedAt || 0),
      reentriesAfterSl: runtime.reentriesAfterSl,
      reentriesAfterTarget: runtime.reentriesAfterTarget,
      adjustmentReentries: runtime.adjustmentReentries,
      pendingAdjustmentReentry: runtime.pendingAdjustmentReentry,
      orderSequenceLog: runtime.orderSequenceLog,
    };
  });
  const tradeById = new Map(incoming.tradeHistory.map((trade) => [trade.id, trade]));
  for (const trade of current.tradeHistory) tradeById.set(trade.id, trade);
  return { bots, tradeHistory: [...tradeById.values()].slice(-5000) };
}
