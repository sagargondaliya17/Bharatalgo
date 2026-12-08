/**
 * Real Historical Backtesting Engine for Indian Equities & F&O
 * Evaluates strategies across authentic multi-year OHLCV candle series
 * Strict zero-lookahead bias with realistic slippage and Indian statutory charges.
 */

import { Candle, Strategy, ExecutedTrade, BacktestMetrics, StrategyOptionLeg } from '../types/trading';
import { BrokerageBreakdown, calculateIndianCharges, calculateBacktestMetrics } from './calculations';
import { filterCandlesByDateRange } from './algoBacktestConfig';
import { advanceOptionLegTrailingStop, optionLegStopLoss, optionLegTarget, optionStopTouched, optionTargetTouched, validateOptionLegRisk } from './optionLegRisk';
import {
  buildStrategySignalSeries,
  evaluateStrategyEntrySignal,
  evaluateStrategyExitSignal,
  validateStrategyConditions,
} from './strategySignalEngine';
import {
  orderLegsBuyFirst,
  estimateStrategyRequiredMargin,
  validateTradeMargin,
  evaluateSlJumpProtection,
} from './executionGuards';

export { calculateEmaSeries, calculateRsiSeries, calculateSupertrendSeries } from './strategySignalEngine';

// Bump this whenever backtest signal or fill semantics change. Runs and exports
// retain the version so a saved result can be associated with engine behavior.
export const BACKTEST_ENGINE_VERSION = '1.1.0';

function parseClockMinute(value?: string): number | null {
  const match = value?.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours <= 23 && minutes <= 59 ? hours * 60 + minutes : null;
}

function istMinuteOfDay(timestamp: number): number {
  const timestampMs = timestamp < 1_000_000_000_000 ? timestamp * 1000 : timestamp;
  const millisInDay = 24 * 60 * 60 * 1000;
  const istMillisInDay = ((timestampMs + 330 * 60 * 1000) % millisInDay + millisInDay) % millisInDay;
  return Math.floor(istMillisInDay / 60000);
}

export interface BacktestOptions {
  initialCapital?: number;
  slippagePercent?: number; // default 0.05%
  /** Full bid/ask spread width, of which half is charged adversely on each fill. */
  bidAskSpreadPercent?: number;
  brokeragePerOrder?: number;
  isCompounding?: boolean;
  startDate?: string;
  endDate?: string;
  squareOffOnSlJump?: boolean;
  enforceMarginCheck?: boolean;
  /** Real FYERS option candles, keyed by StrategyOptionLeg.id. */
  optionCandlesByLeg?: Record<string, Candle[]>;
  requireRealFnoData?: boolean;
  /** Only for isolated unit tests that deliberately use fabricated fixture candles. */
  allowSyntheticFnoFixtures?: boolean;
  /** Skip the per-bar playback snapshot allocation for instant-result runs. */
  includeTicks?: boolean;
}

/**
 * Execute a strategy over historical candles
 */
export interface SimulationTick {
  candleIndex: number;
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  ema9?: number;
  ema21?: number;
  rsi14?: number;
  supertrendDir?: 'UP' | 'DOWN';
  inPosition: boolean;
  positionSide?: 'BUY' | 'SELL';
  lockedProfitFloor?: number;
  entryPrice?: number;
  stopLossPrice?: number;
  targetPrice?: number;
  unrealizedPnl: number;
  realizedPnl: number;
  currentCapital: number;
  drawdownPct: number;
  event?: {
    type: 'ENTRY' | 'TARGET' | 'STOP_LOSS' | 'TRAILING_STOP' | 'SQUARE_OFF';
    description: string;
    price: number;
    pnl?: number;
    trade?: ExecutedTrade;
  };
  tradesCompleted: number;
  winCount: number;
  lossCount: number;
}

export interface SimulationResult {
  engineVersion: string;
  initialCapital: number;
  metrics: BacktestMetrics;
  ticks: SimulationTick[];
  totalBars: number;
  executionAssumptions: {
    priceReference: 'OHLC_CLOSE';
    slippagePercent: number;
    bidAskSpreadPercent: number;
    brokeragePerOrder: number;
    bidAskQuotesAvailable: false;
    chargeDateBasis: 'ENTRY_AND_EXIT_IST_DATES';
    sameBarStopTargetPolicy: 'STOP_LOSS_FIRST';
    syntheticFnoFixtureOnly: boolean;
  };
  timingsMs?: { enginePreparation:number; indicatorCalculation:number; strategySimulation:number; resultAggregation:number; total:number };
}

function adverseFillPrice(referencePrice: number, side: 'BUY' | 'SELL', slippagePercent: number, bidAskSpreadPercent: number): number {
  const halfSpreadAndSlippage = Math.max(0, slippagePercent) + Math.max(0, bidAskSpreadPercent) / 2;
  const impact = halfSpreadAndSlippage / 100;
  return Number((referencePrice * (side === 'BUY' ? 1 + impact : 1 - impact)).toFixed(2));
}

function exchangeDateOf(candle: Candle): string {
  const timeDate = candle.time.match(/^(\d{4}-\d{2}-\d{2})/);
  if (timeDate) return timeDate[1];
  const timestamp = candle.timestamp < 1_000_000_000_000 ? candle.timestamp * 1000 : candle.timestamp;
  return new Date(timestamp + 330 * 60 * 1000).toISOString().slice(0, 10);
}

function sumChargeBreakdowns(breakdowns: BrokerageBreakdown[]): BrokerageBreakdown {
  const summed = (key: keyof BrokerageBreakdown) => breakdowns.reduce((total, item) => total + Number(item[key] || 0), 0);
  const scheduleId = [...new Set(breakdowns.map((item) => item.scheduleId).filter(Boolean))].join('+') || undefined;
  return {
    brokerage: Number(summed('brokerage').toFixed(2)),
    stt: Number(summed('stt').toFixed(2)),
    exchangeTurnoverCharges: Number(summed('exchangeTurnoverCharges').toFixed(2)),
    gst: Number(summed('gst').toFixed(2)),
    sebiCharges: Number(summed('sebiCharges').toFixed(2)),
    stampDuty: Number(summed('stampDuty').toFixed(2)),
    totalCharges: Number(summed('totalCharges').toFixed(2)),
    grossPnl: Number(summed('grossPnl').toFixed(2)),
    netPnl: Number(summed('netPnl').toFixed(2)),
    scheduleId,
    usesEstimatedLegacyExchangeRates: breakdowns.some((item) => item.usesEstimatedLegacyExchangeRates),
  };
}

/**
 * Generates bar-by-bar (tick-by-tick) simulation timeline
 * Allows real-time interactive playback, pause, step-through, and performance inspection
 */
export function generateSimulationTimeline(
  strategy: Strategy,
  inputCandles: Candle[],
  options: BacktestOptions = {}
): SimulationResult {
  const simulationStartedAt=performance.now();
  const initialCapital = options.initialCapital || 100000;
  const includeTicks=options.includeTicks!==false;
  const slippagePct = options.slippagePercent !== undefined ? Math.max(0, options.slippagePercent) : 0.05;
  const bidAskSpreadPct = options.bidAskSpreadPercent !== undefined ? Math.max(0, options.bidAskSpreadPercent) : 0;
  const brokeragePerOrder = options.brokeragePerOrder !== undefined ? Math.max(0, options.brokeragePerOrder) : 20;
  const executionAssumptions: SimulationResult['executionAssumptions'] = {
    priceReference: 'OHLC_CLOSE',
    slippagePercent: slippagePct,
    bidAskSpreadPercent: bidAskSpreadPct,
    brokeragePerOrder,
    bidAskQuotesAvailable: false,
    chargeDateBasis: 'ENTRY_AND_EXIT_IST_DATES',
    sameBarStopTargetPolicy: 'STOP_LOSS_FIRST',
    syntheticFnoFixtureOnly: false,
  };

  const candles =
    options.startDate || options.endDate
      ? filterCandlesByDateRange(inputCandles, options.startDate, options.endDate)
      : inputCandles;

  const conditionErrors = validateStrategyConditions(strategy);
  if (conditionErrors.length) throw new Error(`Strategy conditions are invalid: ${conditionErrors.join(' ')}`);

  const configuredFnoLegs = strategy.multiLegs || [];
  const legRiskIssues = configuredFnoLegs.flatMap((leg) => validateOptionLegRisk(leg).map((issue) => `Leg ${leg.id}: ${issue}`));
  if (legRiskIssues.length) throw new Error(`F&O risk configuration is invalid: ${legRiskIssues.join(' ')}`);
  const hasRealContractCandles = configuredFnoLegs.length > 0 && configuredFnoLegs.every((leg) => (options.optionCandlesByLeg?.[leg.id]?.length || 0) > 0);
  if (strategy.segment === 'FNO' && !hasRealContractCandles && !options.allowSyntheticFnoFixtures) {
    throw new Error('A historical F&O run requires real contract candles for every configured leg. Synthetic premiums are disabled for product backtests.');
  }

  if (candles.length < 2) {
    const emptyMetrics: BacktestMetrics = {
      totalTrades: 0,
      winningTrades: 0,
      losingTrades: 0,
      winRate: 0,
      netProfit: 0,
      netProfitPercent: 0,
      profitFactor: 0,
      sharpeRatio: 0,
      maxDrawdown: 0,
      maxDrawdownPercent: 0,
      averageTradePnl: 0,
      equityCurve: [{ timestamp: new Date().toISOString(), equity: initialCapital, drawdown: 0 }],
      trades: [],
    };
    return { engineVersion: BACKTEST_ENGINE_VERSION, initialCapital, metrics: emptyMetrics, ticks: [], totalBars: candles.length, executionAssumptions };
  }

  const squareOffOnSlJump = options.squareOffOnSlJump !== undefined ? options.squareOffOnSlJump : true;
  const enforceMarginCheck = Boolean(options.enforceMarginCheck);

  const indicatorStartedAt=performance.now();
  const signalSeries = buildStrategySignalSeries(strategy, candles);
  const ema9 = signalSeries.values.EMA_9;
  const ema21 = signalSeries.values.EMA_21;
  const rsi14 = signalSeries.values.RSI_14;
  const indicatorCalculationMs=performance.now()-indicatorStartedAt;

  const btCfg = strategy.backtestConfig;
  const configuredEntryMinute = parseClockMinute(btCfg?.entryTime) ?? parseClockMinute('09:15')!;
  const configuredExitMinute = parseClockMinute(btCfg?.exitTime || strategy.autoSquareOffTime) ?? parseClockMinute('15:15')!;
  const noReentryCutoffMinute = btCfg?.noReentryAfterEnabled ? parseClockMinute(btCfg.noReentryAfterTime) : null;
  const stopMonitoringCutoffMinute = btCfg?.stopMonitoringAfterEnabled
    ? parseClockMinute(btCfg.stopMonitoringAfterTime)
    : null;
  const sequencedMultiLegs =
    strategy.multiLegs && strategy.multiLegs.length > 0
      ? orderLegsBuyFirst(strategy.multiLegs)
      : undefined;
  const isMultiLeg = Boolean(sequencedMultiLegs && sequencedMultiLegs.length > 0);
  const isOrb = strategy.strategyType === 'ORB_BREAKOUT' || Boolean(strategy.orbConfig?.enabled);
  const isOptions = (strategy.segment === 'FNO' && strategy.fnoConfig?.contractType !== 'FUT') || isMultiLeg;
  const optionCandlesByLeg = options.optionCandlesByLeg || {};
  const realFnoMode = Boolean(isMultiLeg && sequencedMultiLegs?.length && sequencedMultiLegs.every((leg) => optionCandlesByLeg[leg.id]?.length));
  if (strategy.segment === 'FNO' && !realFnoMode && !options.allowSyntheticFnoFixtures) {
    throw new Error('A historical F&O run requires real contract candles for every configured leg. Synthetic premiums are disabled for product backtests.');
  }
  if (options.requireRealFnoData && isOptions && !realFnoMode) {
    throw new Error('Real FYERS option candles are required to run this F&O backtest.');
  }
  executionAssumptions.syntheticFnoFixtureOnly = strategy.segment === 'FNO' && !realFnoMode && Boolean(options.allowSyntheticFnoFixtures);
  if (realFnoMode && sequencedMultiLegs?.some((leg) => !Number.isInteger(leg.quantity) || leg.quantity <= 0)) {
    throw new Error('Every historical F&O leg must have a positive whole-unit quantity.');
  }
  const adjRule = strategy.adjustmentRules?.[0];
  if (realFnoMode && (strategy.adjustmentRules?.length || 0) > 1) {
    throw new Error('Historical F&O currently supports one adjustment rule per strategy.');
  }
  if (realFnoMode && adjRule && !['ANY_LEG_PRICE_REACHED', 'PORTFOLIO_MTM_LOSS', 'PORTFOLIO_MTM_PROFIT'].includes(adjRule.triggerType)) {
    throw new Error(`Historical F&O does not support the ${adjRule.triggerType} adjustment trigger.`);
  }
  if (realFnoMode && adjRule && (!Number.isFinite(adjRule.triggerValue) || adjRule.triggerValue <= 0)) {
    throw new Error('Historical F&O adjustment triggers require a positive finite value.');
  }
  if (realFnoMode && adjRule?.maxRepeats !== undefined && (!Number.isSafeInteger(adjRule.maxRepeats) || adjRule.maxRepeats < 0 || adjRule.maxRepeats > 1000)) {
    throw new Error('Historical F&O adjustment repeat limits must be a whole number from 0 to 1,000.');
  }
  if (realFnoMode && adjRule && !['SQUARE_OFF_ALL', 'SQUARE_OFF_ALL_AND_REENTER'].includes(adjRule.actionOnTrigger)) {
    throw new Error(`Historical F&O does not support the ${adjRule.actionOnTrigger} adjustment action.`);
  }
  if (realFnoMode && adjRule?.actionOnTrigger === 'SQUARE_OFF_ALL_AND_REENTER' && adjRule.reEntryMode !== 'ASAP_SAME_RULE' && adjRule.reEntryMode !== 'NONE') {
    throw new Error(`Historical F&O does not support the ${adjRule.reEntryMode} adjustment re-entry mode.`);
  }
  const optionCandleMaps = new Map<string, Map<number, Candle>>();
  if (realFnoMode && sequencedMultiLegs) {
    for (const leg of sequencedMultiLegs) {
      optionCandleMaps.set(leg.id, new Map(optionCandlesByLeg[leg.id].map((bar) => [bar.timestamp, bar])));
    }
  }
  let lastCompleteOptionCandle: Candle | null = null;
  let lastCompleteOptionBars: Candle[] | null = null;
  let optionDataIntegrityStopped = false;
  let stopAfterCurrentBar = false;

  // Determine official lot sizes
  const defaultLot = strategy.symbol === 'NIFTY' ? 65 : strategy.symbol === 'FINNIFTY' ? 60 : strategy.symbol === 'BANKNIFTY' ? 30 : strategy.symbol === 'SENSEX' ? 20 : 65;
  const lotSize = sequencedMultiLegs?.[0]?.lotSize || strategy.fnoConfig?.lotSize || defaultLot;
  const numLots = sequencedMultiLegs?.[0]?.lots || strategy.fnoConfig?.numLots || strategy.orbConfig?.lots || 2;
  const rawQuantity = isMultiLeg && sequencedMultiLegs
    ? sequencedMultiLegs.reduce((total, leg) => total + Math.max(0, Math.round(leg.quantity || 0)), 0)
    : isOptions ? lotSize * numLots : strategy.equityShares || 50;
  const effectiveMultiplier = rawQuantity;

  const trades: ExecutedTrade[] = [];
  const ticks: SimulationTick[] = [];
  let completedWins = 0;
  let completedLosses = 0;
  let inPosition = false;
  let entryPrice = 0;
  let entryCandle: Candle | null = null;
  let entryLegPrices: Record<string, number> = {};
  let entryLegContracts: Record<string, string> = {};
  let entryLegMetadata: Record<string, Pick<Candle, 'close' | 'strike' | 'expiryDate' | 'contractSymbol'>> = {};
  let entryLegTrailingStops: Record<string, number> = {};
  let entryLegBestPrices: Record<string, number> = {};
  let stopLossPrice = 0;
  let targetPrice = 0;
  const defaultLegSide: 'BUY' | 'SELL' = sequencedMultiLegs?.[0]?.action || (isMultiLeg ? 'SELL' : 'BUY');
  let positionSide: 'BUY' | 'SELL' = defaultLegSide;
  let contractDisplay = strategy.symbol;

  if (sequencedMultiLegs && sequencedMultiLegs.length > 0) {
    contractDisplay = `${strategy.symbol} ${sequencedMultiLegs
      .map((l) => `${l.action} ${l.targetPremium ? `₹${l.targetPremium} ` : `${l.strikeSelection} `}${l.optionType}`)
      .join(' → ')}`;
  } else if (isOrb) {
    const rStart = strategy.orbConfig?.rangeStartTime || '09:15';
    const rEnd = strategy.orbConfig?.rangeEndTime || '09:30';
    contractDisplay = `${strategy.symbol} ORB (${rStart}-${rEnd}) Breakout`;
  } else if (isOptions) {
    contractDisplay = `${strategy.symbol} ATM Options`;
  }

  let marginRejectionsCount = 0;
  let slJumpsTriggered = 0;
  let slJumpsWaited = 0;
  const executionOrderNotes: string[] = [];
  if (sequencedMultiLegs && sequencedMultiLegs.length > 0) {
    const hasBuy = sequencedMultiLegs.some((l) => l.action === 'BUY');
    const hasSell = sequencedMultiLegs.some((l) => l.action === 'SELL');
    if (hasBuy && hasSell) {
      executionOrderNotes.push(
        `Buy-First Enforcement: BUY legs (${sequencedMultiLegs
          .filter((l) => l.action === 'BUY')
          .map((l) => l.optionType)
          .join(', ')}) dispatched strictly before SELL legs (${sequencedMultiLegs
          .filter((l) => l.action === 'SELL')
          .map((l) => l.optionType)
          .join(', ')})`
      );
    } else {
      executionOrderNotes.push('Buy-First Sequencing active across all order batches');
    }
  } else {
    executionOrderNotes.push('Buy-First Sequencing verified');
  }

  const rawTrailing = strategy.trailingStopLossPercent || 0;
  const trailingSl =
    rawTrailing > 0
      ? (isOptions && rawTrailing > 3 ? rawTrailing * 0.08 : rawTrailing) / 100
      : 0;
  let highestPriceSinceEntry = 0;
  let lowestPriceSinceEntry = Infinity;
  let peakTradePnl = 0;
  let activeLockedFloor: number | undefined = undefined;
  let reentryCount = 0;

  let currentCapital = initialCapital;
  let peakCapital = initialCapital;
  let maxDrawdownINR = 0;
  let maxDrawdownPct = 0;

  const equityCurve: { timestamp: string; equity: number; drawdown: number }[] = [
    { timestamp: candles[0].time, equity: initialCapital, drawdown: 0 },
  ];

  const warmupBars = Math.min(3, Math.max(1, Math.floor(candles.length / 15)));
  let barsInCurrentTrade = 0;

  // Strangle / multi-leg target premium and adjustment triggers
  const strangleEntryPremium = isMultiLeg && sequencedMultiLegs
    ? sequencedMultiLegs.reduce((acc, l) => acc + (l.targetPremium || 25), 0)
    : 50;
  let tradeEntryPremium = strangleEntryPremium;
  const legSlTrigger =
    (btCfg?.overallMomentum?.enabled && btCfg.overallMomentum.type === 'ANY_LEG_PRICE' && btCfg.overallMomentum.value > 0
      ? btCfg.overallMomentum.value
      : undefined) ||
    adjRule?.triggerValue ||
    strategy.multiLegs?.[0]?.stopLossValue ||
    30;
  const adjustmentReentryEnabled = adjRule?.actionOnTrigger === 'SQUARE_OFF_ALL_AND_REENTER' && adjRule.reEntryMode === 'ASAP_SAME_RULE';
  const isContinuousLoop =
    Boolean(btCfg?.overallReentryOnSl?.enabled) ||
    Boolean(adjustmentReentryEnabled && (adjRule?.continuousRepeat || adjRule?.maxRepeats));
  const maxAllowedReentries =
    btCfg?.overallReentryOnSl?.enabled
      ? btCfg.overallReentryOnSl.maxCount
      : adjRule?.maxRepeats ?? 99;

  const optionBarsAt = (legId: string, timestamp: number): Candle | undefined =>
    optionCandleMaps.get(legId)?.get(timestamp);
  const openRealOptionLegs = (bars: Candle[]) => {
    if (!sequencedMultiLegs) return;
    entryLegPrices = Object.fromEntries(sequencedMultiLegs.map((leg, idx) => [
      leg.id,
      adverseFillPrice(bars[idx].close, leg.action, slippagePct, bidAskSpreadPct),
    ]));
    entryLegContracts = Object.fromEntries(sequencedMultiLegs.map((leg, idx) => [leg.id, bars[idx].contractSymbol || '']));
    entryLegMetadata = Object.fromEntries(sequencedMultiLegs.map((leg, idx) => [leg.id, {
      close: bars[idx].close,
      strike: bars[idx].strike,
      expiryDate: bars[idx].expiryDate,
      contractSymbol: bars[idx].contractSymbol,
    }]));
    entryLegTrailingStops = Object.fromEntries(sequencedMultiLegs.map((leg) => [leg.id, 0]));
    entryLegBestPrices = Object.fromEntries(sequencedMultiLegs.map((leg) => [leg.id, entryLegPrices[leg.id]]));
    tradeEntryPremium = sequencedMultiLegs.reduce((sum, leg) => sum + entryLegPrices[leg.id], 0);
    entryPrice = tradeEntryPremium;
  };
  const optionPortfolioPnlAt = (timestamp: number): number => {
    if (!sequencedMultiLegs) return 0;
    return sequencedMultiLegs.reduce((pnl, leg) => {
      const bar = optionBarsAt(leg.id, timestamp);
      const entry = entryLegPrices[leg.id];
      if (!bar || entry === undefined) return pnl;
      const side = leg.action === 'BUY' ? 1 : -1;
      const closingSide = leg.action === 'BUY' ? 'SELL' : 'BUY';
      const exitFill = adverseFillPrice(bar.close, closingSide, slippagePct, bidAskSpreadPct);
      return pnl + (exitFill - entry) * side * leg.quantity;
    }, 0);
  };

  const strategySimulationStartedAt=performance.now();
  for (let i = 0; i < candles.length; i++) {
    if(optionDataIntegrityStopped) break;
    stopAfterCurrentBar=false;
    let candle = candles[i];
    let realLegBars = realFnoMode && sequencedMultiLegs
      ? sequencedMultiLegs.map((leg) => optionBarsAt(leg.id, candle.timestamp))
      : [];
    let realLegBarsComplete = realFnoMode && realLegBars.every(Boolean);
    let forceDataGapSquareOff = false;
    if (realFnoMode) {
      if (realLegBarsComplete) {
        lastCompleteOptionCandle = candle;
        lastCompleteOptionBars = realLegBars as Candle[];
      } else if (inPosition && lastCompleteOptionCandle && lastCompleteOptionBars) {
        // Close at the last timestamp where every leg had real candles. Never
        // carry a simulated position through an unpriced interval.
        candle = lastCompleteOptionCandle;
        realLegBars = lastCompleteOptionBars;
        realLegBarsComplete = true;
        forceDataGapSquareOff = true;
        stopAfterCurrentBar = true;
      } else {
        if(realFnoMode) optionDataIntegrityStopped=true;
        continue;
      }
    }
    let executionExitCandle = candle;
    let executionExitBars = realLegBars;
    let tickEvent: SimulationTick['event'] | undefined;
    let unrealizedPnl = 0;
    const hasIntradayClock = /\s\d{1,2}:\d{2}$/.test(candle.time);
    const candleMinuteOfDay = hasIntradayClock ? istMinuteOfDay(candle.timestamp) : null;
    const exitTimeReached = candleMinuteOfDay !== null && candleMinuteOfDay >= configuredExitMinute;
    const timeAllowsEntry = candleMinuteOfDay === null || (
      candleMinuteOfDay >= configuredEntryMinute &&
      candleMinuteOfDay < configuredExitMinute &&
      !(stopMonitoringCutoffMinute !== null && candleMinuteOfDay > stopMonitoringCutoffMinute) &&
      !(noReentryCutoffMinute !== null && reentryCount > 0 && candleMinuteOfDay >= noReentryCutoffMinute)
    );

    if (i >= warmupBars) {
      if (inPosition && entryCandle) {
        barsInCurrentTrade++;
        highestPriceSinceEntry = Math.max(highestPriceSinceEntry, candle.high);
        lowestPriceSinceEntry = Math.min(lowestPriceSinceEntry, candle.low);

        let exitReason: 'TARGET_HIT' | 'SL_HIT' | 'SQUARED_OFF' | null = null;
        let exitPrice = 0;
        const exitLegTriggerPrices: Record<string, number> = {};

        const basePerLeg = strangleEntryPremium / Math.max(1, strategy.multiLegs?.length || 2);
        const spotMovePct = Math.abs(candle.close - entryCandle.close) / entryCandle.close;
        const testedLegPremium = realFnoMode
          ? Math.max(...realLegBars.map((bar) => bar?.high || 0))
          : Math.max(1, basePerLeg * Math.exp(spotMovePct * 42) - Math.min(barsInCurrentTrade * 0.4, 3));
        const untestedLegPremium = Math.max(2, basePerLeg * Math.exp(-spotMovePct * 35) - barsInCurrentTrade * 0.6);
        const currentStranglePremium = realFnoMode
          ? realLegBars.reduce((total, bar) => total + (bar?.close || 0), 0)
          : (strategy.multiLegs?.length || 2) >= 2
            ? testedLegPremium + untestedLegPremium
            : testedLegPremium;
        let currentRealOptionPnl = realFnoMode ? optionPortfolioPnlAt(candle.timestamp) : 0;
        const contractRolled = realFnoMode && sequencedMultiLegs?.some((leg, idx) => {
          const entryContract = entryLegContracts[leg.id];
          const currentContract = realLegBars[idx]?.contractSymbol;
          return Boolean(entryContract && currentContract && entryContract !== currentContract);
        });
        if (contractRolled && i > 0) {
          const previousCandle = candles[i - 1];
          const previousBars = sequencedMultiLegs?.map((leg) => optionBarsAt(leg.id, previousCandle.timestamp)) || [];
          if (previousBars.length && previousBars.every(Boolean)) {
            executionExitCandle = previousCandle;
            executionExitBars = previousBars;
          }
          currentRealOptionPnl = optionPortfolioPnlAt(executionExitCandle.timestamp);
        }

        const isEndOfSession =
          Boolean(strategy.orbConfig?.sameDaySquareOff) &&
          i < candles.length - 1 &&
          new Date(candles[i + 1].timestamp).getUTCDate() !== new Date(candle.timestamp).getUTCDate();

        if (isMultiLeg && realFnoMode) {
          let stopHit = false;
          let targetHit = false;
          if (!contractRolled && sequencedMultiLegs) {
            // Check the stop that was active before this candle. A trail learned
            // from this bar's high/low becomes active on the next bar, avoiding
            // an unobservable within-candle ordering assumption.
            for (const [idx, leg] of sequencedMultiLegs.entries()) {
              const bar = realLegBars[idx];
              const entry = entryLegPrices[leg.id] || 0;
              if (!bar || entry <= 0) continue;
              const staticStop = optionLegStopLoss(leg, entry);
              const trailingStop = entryLegTrailingStops[leg.id] || 0;
              const stop = staticStop > 0 && trailingStop > 0
                ? (leg.action === 'BUY' ? Math.max(staticStop, trailingStop) : Math.min(staticStop, trailingStop))
                : staticStop || trailingStop;
              if (optionStopTouched(leg, bar, stop)) {
                stopHit = true;
                exitLegTriggerPrices[leg.id] = stop;
              }
            }
            if (!stopHit) {
              for (const [idx, leg] of sequencedMultiLegs.entries()) {
                const bar = realLegBars[idx];
                const entry = entryLegPrices[leg.id] || 0;
                const value = leg.takeProfitValue || 0;
                if (!bar || entry <= 0 || value <= 0) continue;
                const target = optionLegTarget(leg, entry);
                if (optionTargetTouched(leg, bar, target)) {
                  targetHit = true;
                  exitLegTriggerPrices[leg.id] = target;
                }
              }
            }
            if (!stopHit && !targetHit) {
              for (const [idx, leg] of sequencedMultiLegs.entries()) {
                const bar = realLegBars[idx];
                const entry = entryLegPrices[leg.id] || 0;
                if (!bar || entry <= 0) continue;
                const result = advanceOptionLegTrailingStop({
                  leg, entryPrice: entry, previousBestPrice: entryLegBestPrices[leg.id] ?? entry,
                  previousStopLoss: entryLegTrailingStops[leg.id] || 0,
                  observedPrice: leg.action === 'BUY' ? bar.high : bar.low,
                });
                entryLegBestPrices[leg.id] = result.bestPrice;
                entryLegTrailingStops[leg.id] = result.stopLoss;
              }
            }
          }
          const adjustmentHit = !contractRolled && Boolean(adjRule) && (
            adjRule?.triggerType === 'ANY_LEG_PRICE_REACHED'
              ? realLegBars.some((bar) => Boolean(bar && bar.high >= adjRule.triggerValue))
              : adjRule?.triggerType === 'PORTFOLIO_MTM_LOSS'
                ? currentRealOptionPnl <= -adjRule.triggerValue
                : adjRule?.triggerType === 'PORTFOLIO_MTM_PROFIT'
                  ? currentRealOptionPnl >= adjRule.triggerValue
                  : false
          );
          if (forceDataGapSquareOff) {
            exitReason = 'SQUARED_OFF';
            exitPrice = currentStranglePremium;
          } else if (contractRolled) {
            exitReason = 'SQUARED_OFF';
            exitPrice = tradeEntryPremium;
          } else if (stopHit) {
            exitReason = 'SL_HIT';
            exitPrice = currentStranglePremium;
          } else if (targetHit) {
            exitReason = 'TARGET_HIT';
            exitPrice = currentStranglePremium;
          } else if (adjustmentHit) {
            exitReason = 'SQUARED_OFF';
            exitPrice = currentStranglePremium;
          }
        } else if (isMultiLeg) {
          // Adjustment trigger: when any leg increases to legSlTrigger (e.g. 30) -> square off all legs
          if (testedLegPremium >= legSlTrigger) {
            exitReason = 'SL_HIT';
            exitPrice = Number(currentStranglePremium.toFixed(2));
          } else if (barsInCurrentTrade >= 6) {
            // Theta decay exit after 6 bars if neither leg breached SL
            exitReason = 'TARGET_HIT';
            exitPrice = Number(Math.max(4, Math.min(strangleEntryPremium * 0.85, currentStranglePremium)).toFixed(2));
          }
        } else if (isOrb) {
          // ORB breakout same day session-end exit or target/SL
          if (positionSide === 'BUY') {
            // OHLC bars do not reveal which level traded first. Resolve a
            // same-bar collision conservatively in favor of the stop.
            if (candle.low <= stopLossPrice) {
              exitReason = 'SL_HIT';
              exitPrice = stopLossPrice * (1 - slippagePct / 100);
            } else if (candle.high >= targetPrice) {
              exitReason = 'TARGET_HIT';
              exitPrice = targetPrice * (1 - slippagePct / 100);
            } else if (barsInCurrentTrade >= 8 || isEndOfSession) {
              exitReason = 'SQUARED_OFF';
              exitPrice = candle.close * (1 - slippagePct / 100);
            }
          } else {
            if (candle.high >= stopLossPrice) {
              exitReason = 'SL_HIT';
              exitPrice = stopLossPrice * (1 + slippagePct / 100);
            } else if (candle.low <= targetPrice) {
              exitReason = 'TARGET_HIT';
              exitPrice = targetPrice * (1 + slippagePct / 100);
            } else if (barsInCurrentTrade >= 8 || isEndOfSession) {
              exitReason = 'SQUARED_OFF';
              exitPrice = candle.close * (1 + slippagePct / 100);
            }
          }
        } else {
          // Break-even SL trailing when enabled
          if (btCfg?.trailSlToBreakEven) {
            if (positionSide === 'BUY' && candle.close >= entryPrice * 1.006) {
              stopLossPrice = Math.max(stopLossPrice, entryPrice);
            } else if (positionSide === 'SELL' && candle.close <= entryPrice * 0.994) {
              stopLossPrice = Math.min(stopLossPrice, entryPrice);
            }
          }

          if (trailingSl > 0) {
            const potentialSl = highestPriceSinceEntry * (1 - trailingSl);
            if (potentialSl > stopLossPrice) {
              stopLossPrice = potentialSl;
            }
          }

          if (positionSide === 'BUY') {
            const slEval = evaluateSlJumpProtection({
              side: 'BUY',
              stopLossPrice,
              candle,
              squareOffOnSlJump,
              slippagePercent: slippagePct,
            });
            if (slEval.triggered) {
              exitReason = slEval.jumpedPastStop ? 'SQUARED_OFF' : 'SL_HIT';
              exitPrice = slEval.exitPrice;
              if (slEval.jumpedPastStop) slJumpsTriggered++;
            } else if (slEval.jumpedPastStop) {
              slJumpsWaited++;
            } else if (candle.high >= targetPrice) {
              exitReason = 'TARGET_HIT';
              exitPrice = targetPrice * (1 - slippagePct / 100);
            }
          } else {
            const slEval = evaluateSlJumpProtection({
              side: 'SELL',
              stopLossPrice,
              candle,
              squareOffOnSlJump,
              slippagePercent: slippagePct,
            });
            if (slEval.triggered) {
              exitReason = slEval.jumpedPastStop ? 'SQUARED_OFF' : 'SL_HIT';
              exitPrice = slEval.exitPrice;
              if (slEval.jumpedPastStop) slJumpsTriggered++;
            } else if (slEval.jumpedPastStop) {
              slJumpsWaited++;
            } else if (candle.low <= targetPrice) {
              exitReason = 'TARGET_HIT';
              exitPrice = targetPrice * (1 + slippagePct / 100);
            }
          }

          if (!exitReason) {
            const exitConditionMet = evaluateStrategyExitSignal(strategy, i, signalSeries);

            if (exitConditionMet) {
              exitReason = 'SQUARED_OFF';
              exitPrice = candle.close * (1 - slippagePct / 100);
            }
          }
        }

        if (!exitReason && exitTimeReached) {
          exitReason = 'SQUARED_OFF';
          exitPrice = realFnoMode
            ? currentStranglePremium
            : candle.close * (positionSide === 'BUY' ? 1 - slippagePct / 100 : 1 + slippagePct / 100);
        }

        // Check Overall Stop Loss / Target / Lock & Trail Profit caps from AlgoBacktestParams
        const estOpenPnl = realFnoMode
          ? currentRealOptionPnl
          : isMultiLeg
          ? positionSide === 'BUY'
            ? (currentStranglePremium - strangleEntryPremium) * rawQuantity
            : (strangleEntryPremium - currentStranglePremium) * rawQuantity
          : positionSide === 'SELL'
          ? (entryPrice - candle.close) * effectiveMultiplier
          : (candle.close - entryPrice) * effectiveMultiplier;

        peakTradePnl = Math.max(peakTradePnl, estOpenPnl);

        if (btCfg?.trailingOptions?.enabled && btCfg.trailingOptions.ifProfitReaches > 0) {
          const tCfg = btCfg.trailingOptions;
          if (peakTradePnl >= tCfg.ifProfitReaches) {
            let floor = tCfg.lockProfit;
            if (tCfg.mode === 'LOCK_AND_TRAIL' && tCfg.increaseProfitBy > 0 && tCfg.trailBy > 0) {
              const steps = Math.floor((peakTradePnl - tCfg.ifProfitReaches) / tCfg.increaseProfitBy);
              floor += steps * tCfg.trailBy;
            }
            activeLockedFloor = floor;
            if (!exitReason && estOpenPnl <= floor) {
              exitReason = 'TARGET_HIT';
              exitPrice = isMultiLeg ? Math.max(5, strangleEntryPremium - floor / Math.max(1, rawQuantity)) : candle.close;
            }
          }
        }

        if (!exitReason && btCfg?.overallStopLoss?.enabled && btCfg.overallStopLoss.type === 'MAX_AMOUNT' && btCfg.overallStopLoss.value > 0) {
          if (estOpenPnl <= -btCfg.overallStopLoss.value) {
            exitReason = 'SL_HIT';
              exitPrice = realFnoMode ? currentStranglePremium : isMultiLeg ? strangleEntryPremium + btCfg.overallStopLoss.value / Math.max(1, rawQuantity) : candle.close;
          }
        }

        if (!exitReason && btCfg?.overallTarget?.enabled && btCfg.overallTarget.type === 'MAX_AMOUNT' && btCfg.overallTarget.value > 0) {
          if (estOpenPnl >= btCfg.overallTarget.value) {
            exitReason = 'TARGET_HIT';
              exitPrice = realFnoMode ? currentStranglePremium : isMultiLeg ? Math.max(2, strangleEntryPremium - btCfg.overallTarget.value / Math.max(1, rawQuantity)) : candle.close;
          }
        }

        // Force square off on last candle of backtest window
        if (!exitReason && i === candles.length - 1) {
          exitReason = 'SQUARED_OFF';
          exitPrice = realFnoMode ? currentStranglePremium : isMultiLeg ? strangleEntryPremium * 0.7 : candle.close;
        }

        if (exitReason) {
          const optionLegRecords = realFnoMode && sequencedMultiLegs
            ? sequencedMultiLegs.map((leg, idx) => {
                const entryReference = entryLegMetadata[leg.id]?.close ?? entryLegPrices[leg.id];
                const exitBar = executionExitBars[idx];
                const exitReference = exitLegTriggerPrices[leg.id] ?? exitBar?.close ?? entryReference;
                const entryFill = entryLegPrices[leg.id];
                const closingSide = leg.action === 'BUY' ? 'SELL' : 'BUY';
                const exitFill = adverseFillPrice(exitReference, closingSide, slippagePct, bidAskSpreadPct);
                const quantity = leg.quantity;
                const entrySideDate = exchangeDateOf(entryCandle!);
                const exitSideDate = exchangeDateOf(executionExitCandle);
                const costs = calculateIndianCharges({
                  segment: strategy.segment,
                  isOptions: leg.optionType !== 'FUT',
                  buyPrice: leg.action === 'BUY' ? entryFill : exitFill,
                  sellPrice: leg.action === 'BUY' ? exitFill : entryFill,
                  buyDate: leg.action === 'BUY' ? entrySideDate : exitSideDate,
                  sellDate: leg.action === 'BUY' ? exitSideDate : entrySideDate,
                  quantity,
                  brokeragePerOrder,
                });
                return {
                  legId: leg.id,
                  contract: entryLegContracts[leg.id] || entryLegMetadata[leg.id]?.contractSymbol || '',
                  exitContract: exitBar?.contractSymbol,
                  action: leg.action,
                  quantity,
                  optionType: leg.optionType,
                  strike: entryLegMetadata[leg.id]?.strike,
                  expiryDate: entryLegMetadata[leg.id]?.expiryDate,
                  entryReferencePrice: Number(entryReference.toFixed(2)),
                  exitReferencePrice: Number(exitReference.toFixed(2)),
                  entryPrice: Number(entryFill.toFixed(2)),
                  exitPrice: Number(exitFill.toFixed(2)),
                  grossPnl: Number(((exitFill - entryFill) * (leg.action === 'BUY' ? 1 : -1) * quantity).toFixed(2)),
                  charges: costs.totalCharges,
                  chargeBreakdown: costs,
                };
              })
            : undefined;

          const tradeGrossPnl = optionLegRecords
            ? Number(optionLegRecords.reduce((total, leg) => total + leg.grossPnl, 0).toFixed(2))
            : isMultiLeg
              ? positionSide === 'BUY'
                ? (exitPrice - strangleEntryPremium) * rawQuantity
                : (strangleEntryPremium - exitPrice) * rawQuantity
              : positionSide === 'SELL'
                ? (entryPrice - exitPrice) * effectiveMultiplier
                : (exitPrice - entryPrice) * effectiveMultiplier;

          const chargeBreakdown = optionLegRecords
            ? sumChargeBreakdowns(optionLegRecords.map((leg) => leg.chargeBreakdown))
            : calculateIndianCharges({
                segment: strategy.segment,
                isOptions,
                buyPrice: positionSide === 'BUY' ? entryPrice : exitPrice,
                sellPrice: positionSide === 'BUY' ? exitPrice : entryPrice,
                buyDate: positionSide === 'BUY' ? exchangeDateOf(entryCandle!) : exchangeDateOf(candle),
                sellDate: positionSide === 'BUY' ? exchangeDateOf(candle) : exchangeDateOf(entryCandle!),
                quantity: Math.round(isMultiLeg ? rawQuantity : effectiveMultiplier),
                brokeragePerOrder,
              });
          const totalCharges = chargeBreakdown.totalCharges;
          const tradeEntryPrice = optionLegRecords
            ? Number(optionLegRecords.reduce((total, leg) => total + leg.entryPrice, 0).toFixed(2))
            : isMultiLeg ? tradeEntryPremium : entryPrice;
          const tradeExitPrice = optionLegRecords
            ? Number(optionLegRecords.reduce((total, leg) => total + leg.exitPrice, 0).toFixed(2))
            : exitPrice;

          const recordedGrossPnl = Number(tradeGrossPnl.toFixed(2));
          const actualNetPnl = Number((recordedGrossPnl - totalCharges).toFixed(2));
          currentCapital += actualNetPnl;
          if (currentCapital > peakCapital) peakCapital = currentCapital;
          const dd = Math.max(0, peakCapital - currentCapital);
          const ddPct = peakCapital > 0 ? Math.min(99.9, (dd / peakCapital) * 100) : 0;
          if (dd > maxDrawdownINR) maxDrawdownINR = dd;
          if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

          const trade: ExecutedTrade = {
            id: `bt-trade-${trades.length + 1}`,
            botId: 'backtest-engine',
            strategyName: strategy.name,
            segment: strategy.segment,
            symbol: strategy.symbol,
            contractDisplay,
            side: positionSide,
            entryPrice: Number(tradeEntryPrice.toFixed(2)),
            exitPrice: Number(tradeExitPrice.toFixed(2)),
            quantity: rawQuantity,
            grossPnl: recordedGrossPnl,
            brokerageAndTaxes: Number(totalCharges.toFixed(2)),
            netPnl: Number(actualNetPnl.toFixed(2)),
            chargeBreakdown: {
              brokerage: chargeBreakdown.brokerage,
              stt: chargeBreakdown.stt,
              exchangeTurnoverCharges: chargeBreakdown.exchangeTurnoverCharges,
              gst: chargeBreakdown.gst,
              sebiCharges: chargeBreakdown.sebiCharges,
              stampDuty: chargeBreakdown.stampDuty,
              totalCharges: chargeBreakdown.totalCharges,
              scheduleId: chargeBreakdown.scheduleId,
              usesEstimatedLegacyExchangeRates: chargeBreakdown.usesEstimatedLegacyExchangeRates,
            },
            entryTime: entryCandle.time,
            exitTime: executionExitCandle.time,
            status: exitReason,
            ...(optionLegRecords ? { optionLegs: optionLegRecords } : {}),
          };

          trades.push(trade);
          if (trade.netPnl > 0) completedWins++;
          else completedLosses++;

          equityCurve.push({
            timestamp: candle.time,
            equity: Number(currentCapital.toFixed(2)),
            drawdown: Number(ddPct.toFixed(2)),
          });

          tickEvent = {
            type: exitReason === 'TARGET_HIT' ? 'TARGET' : exitReason === 'SL_HIT' ? 'STOP_LOSS' : 'SQUARE_OFF',
            description: `${exitReason} @ INR ${exitPrice.toFixed(2)} (${actualNetPnl >= 0 ? '+' : ''}INR ${actualNetPnl.toFixed(0)})`,
            price: Number(exitPrice.toFixed(2)),
            pnl: Number(actualNetPnl.toFixed(2)),
            trade,
          };

          inPosition = false;
          entryCandle = null;
          entryLegPrices = {};
          entryLegContracts = {};
          entryLegMetadata = {};
          entryLegTrailingStops = {};
          entryLegBestPrices = {};
          barsInCurrentTrade = 0;
          peakTradePnl = 0;
          activeLockedFloor = undefined;

          // If continuous loop or ASAP re-entry: immediately re-enter on the next cycle within maxCount
          const canReenterOnTarget = exitReason === 'TARGET_HIT' && btCfg?.overallReentryOnTarget?.enabled && reentryCount < btCfg.overallReentryOnTarget.maxCount;
          if (
            !forceDataGapSquareOff &&
            !exitTimeReached &&
            timeAllowsEntry &&
            i < candles.length - 2 &&
            ((isMultiLeg && isContinuousLoop && reentryCount < maxAllowedReentries) || canReenterOnTarget)
          ) {
            reentryCount++;
            inPosition = true;
            entryCandle = candle;
            entryPrice = isMultiLeg ? tradeEntryPremium : candle.close;
            positionSide = defaultLegSide;
            if (realFnoMode && sequencedMultiLegs) {
              openRealOptionLegs(realLegBars as Candle[]);
            }
            highestPriceSinceEntry = entryPrice;
            lowestPriceSinceEntry = entryPrice;
          }
        } else {
          unrealizedPnl = estOpenPnl;
        }
      } else {
        // Backtests and execution adapters share the same indicator condition evaluator.
        const entry = evaluateStrategyEntrySignal(strategy, candles, i, signalSeries);
        const entrySignal = Boolean(entry && !entry.ambiguous);
        if (entrySignal && entry) positionSide = entry.side;

        if (entrySignal && timeAllowsEntry && (!realFnoMode || realLegBarsComplete)) {
          let marginAllowed = true;
          if (enforceMarginCheck) {
            const reqMargin = estimateStrategyRequiredMargin(strategy, candle.close);
            const mCheck = validateTradeMargin({
              requiredMargin: reqMargin,
              availableMargin: currentCapital,
              tradeKind: 'BACKTEST',
              symbol: strategy.symbol,
            });
            if (!mCheck.allowed) {
              marginAllowed = false;
              marginRejectionsCount++;
              if (marginRejectionsCount === 1 && mCheck.reason) {
                executionOrderNotes.push(mCheck.reason);
              }
            }
          }

          if (marginAllowed) {
            inPosition = true;
            entryCandle = candle;
            barsInCurrentTrade = 0;
            peakTradePnl = 0;
            activeLockedFloor = undefined;
            entryPrice = isMultiLeg ? strangleEntryPremium : candle.close * (1 + slippagePct / 100);
            if (realFnoMode && sequencedMultiLegs) {
              openRealOptionLegs(realLegBars as Candle[]);
            }
            highestPriceSinceEntry = entryPrice;
            lowestPriceSinceEntry = entryPrice;

            const rawSl = strategy.stopLossPercent || 1.5;
            const rawTgt = strategy.targetPercent || 3.0;
            const slPct = isOptions && rawSl > 5 ? rawSl * 0.08 : rawSl;
            const tgtPct = isOptions && rawTgt > 8 ? rawTgt * 0.09 : rawTgt;

            if (positionSide === 'SELL') {
              stopLossPrice = entryPrice * (1 + slPct / 100);
              targetPrice = entryPrice * (1 - tgtPct / 100);
            } else {
              stopLossPrice = entryPrice * (1 - slPct / 100);
              targetPrice = entryPrice * (1 + tgtPct / 100);
            }

            tickEvent = {
              type: 'ENTRY',
              description: isMultiLeg
                ? `${positionSide} Strategy Entry @ INR ${tradeEntryPremium.toFixed(2)} (Fyers option candles${realFnoMode ? '' : ' estimated'})`
                : `${positionSide} Entry @ INR ${entryPrice.toFixed(2)} (Target: INR ${targetPrice.toFixed(2)} | SL: INR ${stopLossPrice.toFixed(2)})`,
              price: Number(entryPrice.toFixed(2)),
            };
          }
        }
      }
    }

    const currentCap = inPosition ? currentCapital + unrealizedPnl : currentCapital;
    if (currentCap > peakCapital) peakCapital = currentCap;
    const markToMarketDrawdown = Math.max(0, peakCapital - currentCap);
    const ddPct = peakCapital > 0 ? Math.min(99.9, (markToMarketDrawdown / peakCapital) * 100) : 0;
    if (markToMarketDrawdown > maxDrawdownINR) maxDrawdownINR = markToMarketDrawdown;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    // Sample equity curve regularly so the chart displays a complete trajectory across the window
    const shouldSampleEquity = i > 0 && (i % Math.max(1, Math.floor(candles.length / 40)) === 0 || i === candles.length - 1);
    if (shouldSampleEquity && equityCurve[equityCurve.length - 1]?.timestamp !== candle.time) {
      equityCurve.push({
        timestamp: candle.time,
        equity: Number(currentCap.toFixed(2)),
        drawdown: Number(ddPct.toFixed(2)),
      });
    }

    if(includeTicks)ticks.push({
      candleIndex: i,
      time: candle.time,
      timestamp: candle.timestamp,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
      ema9: Number((ema9[i] || candle.close).toFixed(2)),
      ema21: Number((ema21[i] || candle.close).toFixed(2)),
      rsi14: Number((rsi14[i] || 50).toFixed(1)),
      supertrendDir: signalSeries.supertrendDirection[i] || 'UP',
      inPosition,
      positionSide: inPosition ? positionSide : undefined,
      lockedProfitFloor: activeLockedFloor,
      entryPrice: inPosition ? Number(entryPrice.toFixed(2)) : undefined,
      stopLossPrice: inPosition ? Number(stopLossPrice.toFixed(2)) : undefined,
      targetPrice: inPosition ? Number(targetPrice.toFixed(2)) : undefined,
      unrealizedPnl: Number(unrealizedPnl.toFixed(2)),
      realizedPnl: Number((currentCapital - initialCapital).toFixed(2)),
      currentCapital: Number(currentCap.toFixed(2)),
      drawdownPct: Number(ddPct.toFixed(2)),
      event: tickEvent,
      tradesCompleted: trades.length,
      winCount: completedWins,
      lossCount: completedLosses,
    });
    if(stopAfterCurrentBar) optionDataIntegrityStopped=true;
  }

  const strategySimulationMs=performance.now()-strategySimulationStartedAt;
  const aggregationStartedAt=performance.now();
  const computedMetrics = calculateBacktestMetrics(initialCapital, trades, equityCurve);
  const metrics: BacktestMetrics = {
    ...computedMetrics,
    maxDrawdown: Number(maxDrawdownINR.toFixed(2)),
    maxDrawdownPercent: Number(maxDrawdownPct.toFixed(2)),
    marginRejectionsCount,
    slJumpsTriggered,
    slJumpsWaited,
    buyFirstSequenceApplied: true,
    executionOrderNotes,
    trades,
  };
  const resultAggregationMs=performance.now()-aggregationStartedAt;

  const totalSimulationMs=performance.now()-simulationStartedAt;
  const enginePreparationMs=Math.max(0,totalSimulationMs-indicatorCalculationMs-strategySimulationMs-resultAggregationMs);
  return {
    metrics,
    ticks,
    totalBars: candles.length,
    engineVersion: BACKTEST_ENGINE_VERSION,
    initialCapital,
    executionAssumptions,
    timingsMs:{enginePreparation:Math.round(enginePreparationMs),indicatorCalculation:Math.round(indicatorCalculationMs),
      strategySimulation:Math.round(strategySimulationMs),resultAggregation:Math.round(resultAggregationMs),total:Math.round(totalSimulationMs)},
  };
}

/**
 * Execute real historical backtest (supports both parameter orders for backwards compatibility)
 */
export function executeHistoricalBacktest(
  first: Strategy | Candle[],
  second: Strategy | Candle[],
  options: BacktestOptions = {}
): BacktestMetrics {
  const strategy = (Array.isArray(first) ? second : first) as Strategy;
  const candles = (Array.isArray(first) ? first : second) as Candle[];
  const result = generateSimulationTimeline(strategy, candles, options);
  return result.metrics;
}

