/**
 * Institutional Execution Guardrails & Validation Engine:
 * 1. Buy-First Execution Sequencing (BUY orders always execute strictly before SELL orders)
 * 2. Strict Insufficient Margin Fallback (Blocks both virtual paper & real live broker trades)
 * 3. Elite-only Live Broker Deployment Gate + Contact Admin / Connect Broker notification
 * 4. Broker Connection On/Off Switch enforcement (no live trades when disconnected)
 * 5. SL Jump Handling (market square-off vs limit wait)
 * 6. Admin-only Strategy Data Interval Diagnostics
 */

import {
  Candle,
  ExecutionBrokerProvider,
  LiveDeployConditions,
  Strategy,
  StrategyOptionLeg,
  UserBrokerConnection,
  UserProfile,
} from '../types/trading';
import { getOfficialNseLotSize, STRIKE_STEPS } from './calculations';
import { calculateNseSpanMargin } from './nseSpanMarginCalculator';
import type { OptionStrategyLeg, StrikeOffset } from './optionsAdjustmentEngine';

export interface SequencedOrderLeg {
  sequenceNumber: number;
  action: 'BUY' | 'SELL';
  label: string;
  optionType: 'CE' | 'PE' | 'FUT' | 'EQ';
  quantity: number;
  lots: number;
  estimatedPrice: number;
  orderTag: string;
}

export interface MarginValidationResult {
  allowed: boolean;
  requiredMargin: number;
  availableMargin: number;
  shortfall: number;
  reason?: string;
}

export interface LiveDeployValidationResult {
  allowed: boolean;
  code?:
    | 'UPGRADE_ELITE_REQUIRED'
    | 'ALGO_ENGINE_HALTED'
    | 'CONTACT_ADMIN_CONNECT_BROKER'
    | 'BROKER_CONNECTION_OFF'
    | 'INVALID_PASSWORD'
    | 'INSUFFICIENT_MARGIN';
  title?: string;
  reason?: string;
  requiredMargin?: number;
  availableMargin?: number;
  sequencedOrders?: SequencedOrderLeg[];
}

export interface SlJumpEvaluation {
  triggered: boolean;
  jumpedPastStop: boolean;
  actionTaken: 'NONE' | 'MARKET_SQUARE_OFF' | 'LIMIT_ORDER_PENDING';
  exitPrice: number;
  note?: string;
}

export interface AdminIntervalDiagnosticReport {
  strategyId: string;
  strategyName: string;
  symbol: string;
  interval: string;
  range: string;
  requestedInterval: string;
  requestedRange: string;
  status: 'HEALTHY' | 'DEGRADED' | 'DATA_UNAVAILABLE';
  severity: 'HEALTHY' | 'WARNING' | 'ERROR';
  errorCode:
    | 'NONE'
    | 'MISSING_CACHE_FILE'
    | 'EMPTY_CANDLE_SERIES'
    | 'INSUFFICIENT_BAR_COVERAGE'
    | 'INTRADAY_HORIZON_EXCEEDED'
    | 'DHAN_DATA_API_UNCONFIGURED'
    | 'FYERS_TOKEN_EXPIRED_OR_UNCONFIGURED'
    | 'KOTAK_NO_HISTORICAL_API'
    | 'PRICE_WICK_ANOMALY';
  summary: string;
  rootCause: string;
  rootCauses: string[];
  remediation: string;
  storedBars: number;
  expectedMinBars: number;
  earliestBarTime?: string;
  latestBarTime?: string;
}

export type StrategyIntervalDiagnostic = AdminIntervalDiagnosticReport;

/**
 * Rule 8: Always buy first and then sell in any condition and order.
 * Pure deterministic comparator placing BUY actions strictly before SELL actions
 * while preserving relative ordering within the same side.
 */
export function orderLegsBuyFirst<T extends { action: 'BUY' | 'SELL' }>(legs: T[]): T[] {
  return [...legs]
    .map((leg, idx) => ({ leg, idx }))
    .sort((a, b) => {
      if (a.leg.action === b.leg.action) return a.idx - b.idx;
      return a.leg.action === 'BUY' ? -1 : 1;
    })
    .map((entry) => entry.leg);
}

/**
 * Generates an explicit BUY-first execution plan for any Strategy (multi-leg, ORB, F&O, or Cash Equity).
 */
export function buildSequencedOrderPlan(
  strategy: Strategy,
  spotPrice: number
): SequencedOrderLeg[] {
  const lotSize = getOfficialNseLotSize(strategy.symbol, strategy.segment);

  if (strategy.multiLegs && strategy.multiLegs.length > 0) {
    const orderedLegs = orderLegsBuyFirst(strategy.multiLegs);
    return orderedLegs.map((leg, i) => ({
      sequenceNumber: i + 1,
      action: leg.action,
      label: leg.strikeSelection === 'POINTS_OFFSET'
        ? `${leg.name || `${strategy.symbol} ${leg.optionType}`} · strike ${leg.strikePrice || 'unset'}`
        : leg.strikeSelection === 'DELTA_CLOSEST'
        ? `${leg.name || `${strategy.symbol} ${leg.optionType}`} · delta ${leg.targetDelta ?? (leg.optionType === 'PE' ? -0.25 : 0.25)}`
        : leg.name || `${strategy.symbol} ${leg.strikeSelection === 'PREMIUM_CLOSEST' ? `₹${leg.targetPremium || 25}` : leg.strikeSelection} ${leg.optionType}`,
      optionType: leg.optionType,
      lots: leg.lots || 1,
      quantity: leg.quantity || (leg.lots || 1) * (leg.lotSize || lotSize),
      estimatedPrice: leg.targetPremium || Math.max(15, Math.round(spotPrice * 0.006)),
      orderTag: leg.action === 'BUY' ? 'BUY_FIRST_PRIORITY' : 'SELL_AFTER_BUY',
    }));
  }

  if (strategy.segment === 'FNO') {
    const lots = strategy.orbConfig?.lots || strategy.fnoConfig?.numLots || 2;
    const qty = lots * lotSize;
    const optType =
      strategy.orbConfig?.enabled
        ? 'CE'
        : strategy.fnoConfig?.contractType || 'CE';
    // Even single-directional entry follows Buy-first queue explicitly
    return [
      {
        sequenceNumber: 1,
        action: 'BUY',
        label: `${strategy.symbol} ATM ${optType}`,
        optionType: optType,
        lots,
        quantity: qty,
        estimatedPrice: Math.max(25, Math.round(spotPrice * 0.006)),
        orderTag: 'BUY_FIRST_PRIORITY',
      },
    ];
  }

  const shares = strategy.equityShares || 100;
  return [
    {
      sequenceNumber: 1,
      action: 'BUY',
      label: `${strategy.symbol} (Cash ${strategy.productType || 'MIS'})`,
      optionType: 'EQ',
      lots: shares,
      quantity: shares,
      estimatedPrice: spotPrice,
      orderTag: 'BUY_FIRST_PRIORITY',
    },
  ];
}

/**
 * Calculates realistic NSE margin required for a strategy / bot deployment
 * considering hedged multi-leg SPAN margin, long option premium, or equity exposure.
 */
export function estimateStrategyRequiredMargin(
  strategy: Strategy,
  spotPrice: number,
  overrideLots?: number
): number {
  if (!Number.isFinite(spotPrice) || spotPrice <= 0) {
    throw new Error('A current Dhan spot quote is required to estimate strategy margin.');
  }
  const safeSpot = spotPrice;
  const lotSize = getOfficialNseLotSize(strategy.symbol, strategy.segment);

  if (strategy.multiLegs && strategy.multiLegs.length > 0) {
    const ordered = orderLegsBuyFirst(strategy.multiLegs);
    const spanLegs: OptionStrategyLeg[] = ordered.map((l, idx) => {
      const lots = overrideLots || l.lots || 1;
      const normOffset: StrikeOffset =
        l.strikeSelection === 'OTM_1' ? 'OTM1'
        : l.strikeSelection === 'OTM_2' ? 'OTM2'
        : l.strikeSelection === 'OTM_3' ? 'OTM3'
        : l.strikeSelection === 'OTM_4' ? 'OTM4'
        : l.strikeSelection === 'OTM_5' ? 'OTM5'
        : l.strikeSelection === 'ITM_1' ? 'ITM1'
        : l.strikeSelection === 'ITM_2' ? 'ITM2'
        : l.strikeSelection === 'ITM_3' ? 'ITM3'
        : l.strikeSelection === 'ITM_4' ? 'ITM4'
        : l.strikeSelection === 'ITM_5' ? 'ITM5'
        : 'ATM';
      const strikeInterval = STRIKE_STEPS[strategy.symbol.toUpperCase()] || 50;
      const offsetMatch = /^(ITM|OTM)_(\d+)$/.exec(l.strikeSelection);
      const directionalOffset = offsetMatch
        ? (offsetMatch[1] === 'ITM' ? -1 : 1) * Number(offsetMatch[2]) * (l.optionType === 'PE' ? -1 : 1)
        : 0;
      const estimatedStrike = l.strikeSelection === 'POINTS_OFFSET'
        ? l.strikePrice
        : Math.floor(safeSpot / strikeInterval + 0.5) * strikeInterval + directionalOffset * strikeInterval;
      if (!Number.isFinite(estimatedStrike) || (estimatedStrike || 0) <= 0) {
        throw new Error(`Leg ${l.id} has no valid strike for margin estimation.`);
      }
      return {
        id: l.id || `leg-${idx}`,
        name: l.name || `${l.action} ${l.optionType}`,
        action: l.action,
        optionType: l.optionType === 'PE' ? 'PE' : 'CE',
        strikeSelection: l.strikeSelection === 'PREMIUM_CLOSEST' ? 'PREMIUM' : 'ATM',
        strikeOffset: normOffset,
        targetPremium: l.targetPremium || 25,
        lots,
        lotSize: l.lotSize || lotSize,
        strikePrice: estimatedStrike!,
        entryPrice: l.targetPremium || Math.max(25, safeSpot * 0.005),
      };
    });
    const spanResult = calculateNseSpanMargin(spanLegs, safeSpot, strategy.symbol);
    return Math.max(1000, spanResult.effectiveCapitalRequired);
  }

  if (strategy.segment === 'FNO') {
    const lots = overrideLots || strategy.orbConfig?.lots || strategy.fnoConfig?.numLots || 2;
    const qty = lots * lotSize;
    if (strategy.fnoConfig?.contractType === 'FUT') {
      return Math.round(safeSpot * qty * 0.14);
    }
    // Option buying requires premium * qty (or estimated ATM ~ 0.65% of spot)
    const estPremium = Math.max(30, safeSpot * 0.0065);
    return Math.round(estPremium * qty);
  }

  // Cash equity (MIS ~ 20% margin, CNC ~ 100% delivery value)
  const shares = strategy.equityShares || 100;
  const notional = safeSpot * shares;
  const mult = strategy.productType === 'MIS' ? 0.2 : 1.0;
  return Math.max(500, Math.round(notional * mult));
}

/**
 * Rule 7: Insufficient Margin Fallback Guard for both Virtual Paper & Real Live Trades.
 */
export function validateTradeMargin(params: {
  requiredMargin: number;
  availableMargin: number;
  tradeKind: 'VIRTUAL_PAPER' | 'REAL_BROKER' | 'BACKTEST';
  symbol: string;
}): MarginValidationResult {
  const req = Math.max(0, Math.round(params.requiredMargin));
  const avail = Math.max(0, Math.round(params.availableMargin));
  if (req > avail) {
    const shortfall = req - avail;
    const modeLabel =
      params.tradeKind === 'REAL_BROKER'
        ? 'Real Broker Trade'
        : params.tradeKind === 'VIRTUAL_PAPER'
        ? 'Virtual Paper Trade'
        : 'Backtest Entry';
    return {
      allowed: false,
      requiredMargin: req,
      availableMargin: avail,
      shortfall,
      reason: `Insufficient Margin Fallback (${modeLabel}): ${params.symbol} requires INR ${req.toLocaleString(
        'en-IN'
      )}, but available margin is INR ${avail.toLocaleString('en-IN')} (Shortfall: INR ${shortfall.toLocaleString(
        'en-IN'
      )}). Order execution blocked.`,
    };
  }
  return {
    allowed: true,
    requiredMargin: req,
    availableMargin: avail,
    shortfall: 0,
  };
}

/**
 * Verifies user password for critical actions (Live Broker Deployment, Global Kill Switch).
 */
export function verifyUserActionPassword(user: UserProfile, enteredPassword: string): boolean {
  const clean = (enteredPassword || '').trim();
  // Password verification is performed by the authenticated server session.
  // Never accept seed/demo credentials from a client profile.
  return Boolean(clean && user.executionPassword && clean === user.executionPassword);
}

/**
 * Rules 4, 5, 7, 8: Comprehensive validation for Deploying a Strategy Live in User's Broker.
 */
export function validateLiveDeployEligibility(params: {
  user: UserProfile;
  strategy: Strategy;
  spotPrice: number;
  algoEngineHalted: boolean;
  conditions?: Partial<LiveDeployConditions>;
  password?: string;
  requirePasswordCheck?: boolean;
}): LiveDeployValidationResult {
  const { user, strategy, spotPrice, algoEngineHalted, conditions, password, requirePasswordCheck } = params;

  if (user.tier !== 'elite' && user.role !== 'admin') {
    return {
      allowed: false,
      code: 'UPGRADE_ELITE_REQUIRED',
      title: 'Quant Elite Package Required',
      reason:
        'Direct live broker API order deployment is exclusive to the Quant Elite package. Upgrade to unlock live broker execution.',
    };
  }

  if (algoEngineHalted) {
    return {
      allowed: false,
      code: 'ALGO_ENGINE_HALTED',
      title: 'Algo Engine Halted by Kill Switch',
      reason:
        'Global emergency kill switch stopped the algo engine. Re-arm the algo engine in Settings or Dashboard before deploying live.',
    };
  }

  const conn: UserBrokerConnection | undefined = user.brokerConnection;
  if (
    !conn ||
    !conn.apiKey?.trim() ||
    !conn.clientId?.trim() ||
    !conn.adminApproved
  ) {
    return {
      allowed: false,
      code: 'CONTACT_ADMIN_CONNECT_BROKER',
      title: 'Contact Admin & Connect Broker First',
      reason:
        'Your broker API bridge is not authorized yet. Please save your broker API credentials in /settings and contact Admin to connect your broker before deploying this strategy live.',
    };
  }

  if (!conn.isConnected) {
    return {
      allowed: false,
      code: 'BROKER_CONNECTION_OFF',
      title: 'Broker Connection is OFF',
      reason: `Connection with ${conn.broker.toUpperCase()} is switched OFF. Turn Broker Connection ON in Settings or Trading Desk to allow live algo orders.`,
    };
  }

  if (requirePasswordCheck && !verifyUserActionPassword(user, password || '')) {
    return {
      allowed: false,
      code: 'INVALID_PASSWORD',
      title: 'Password Verification Failed',
      reason: 'Incorrect execution password. Enter your valid account/execution password to authorize live broker deployment.',
    };
  }

  const requiredMargin = estimateStrategyRequiredMargin(
    strategy,
    spotPrice,
    conditions?.lots
  );
  const availableMargin = conn.availableLiveMargin ?? 0;
  const marginCheck = validateTradeMargin({
    requiredMargin,
    availableMargin,
    tradeKind: 'REAL_BROKER',
    symbol: strategy.symbol,
  });

  if (!marginCheck.allowed) {
    return {
      allowed: false,
      code: 'INSUFFICIENT_MARGIN',
      title: 'Insufficient Live Broker Margin',
      reason: marginCheck.reason,
      requiredMargin,
      availableMargin,
    };
  }

  return {
    allowed: true,
    requiredMargin,
    availableMargin,
    sequencedOrders: buildSequencedOrderPlan(strategy, spotPrice),
  };
}

/**
 * Rule 2: Stop-Loss Jumped Market Square-Off Evaluator.
 * When a bar gaps straight through the trigger + limit protection band, determines whether
 * to immediately square off at the market open gap price or wait for price recovery.
 */
export function evaluateSlJumpProtection(params: {
  side: 'BUY' | 'SELL';
  stopLossPrice: number;
  candle: Candle;
  squareOffOnSlJump: boolean;
  slippagePercent?: number;
}): SlJumpEvaluation {
  const { side, stopLossPrice, candle, squareOffOnSlJump, slippagePercent = 0.05 } = params;
  if (!stopLossPrice || stopLossPrice <= 0) {
    return { triggered: false, jumpedPastStop: false, actionTaken: 'NONE', exitPrice: 0 };
  }

  const jumpBufferRatio = 0.004; // 0.4% sudden gap jump beyond SL trigger level

  if (side === 'BUY') {
    const slBreached = candle.low <= stopLossPrice;
    if (!slBreached) {
      return { triggered: false, jumpedPastStop: false, actionTaken: 'NONE', exitPrice: 0 };
    }
    // Check if market opened well below SL trigger and failed to recover back up to SL trigger
    const jumpedPastStop =
      candle.open < stopLossPrice * (1 - jumpBufferRatio) && candle.high < stopLossPrice;

    if (jumpedPastStop && !squareOffOnSlJump) {
      return {
        triggered: false,
        jumpedPastStop: true,
        actionTaken: 'LIMIT_ORDER_PENDING',
        exitPrice: 0,
        note: `SL limit @ ₹${stopLossPrice.toFixed(2)} jumped (open ₹${candle.open.toFixed(2)}); waiting per Settings.`,
      };
    }

    const baseFill = jumpedPastStop ? candle.open : Math.min(candle.open, stopLossPrice);
    const fill = Math.max(0.05, baseFill * (1 - slippagePercent / 100));
    return {
      triggered: true,
      jumpedPastStop,
      actionTaken: 'MARKET_SQUARE_OFF',
      exitPrice: Number(fill.toFixed(2)),
    };
  }

  // SELL position SL is above entry
  const slBreached = candle.high >= stopLossPrice;
  if (!slBreached) {
    return { triggered: false, jumpedPastStop: false, actionTaken: 'NONE', exitPrice: 0 };
  }
  const jumpedPastStop =
    candle.open > stopLossPrice * (1 + jumpBufferRatio) && candle.low > stopLossPrice;

  if (jumpedPastStop && !squareOffOnSlJump) {
    return {
      triggered: false,
      jumpedPastStop: true,
      actionTaken: 'LIMIT_ORDER_PENDING',
      exitPrice: 0,
      note: `Short SL limit @ ₹${stopLossPrice.toFixed(2)} jumped (open ₹${candle.open.toFixed(2)}); waiting per Settings.`,
    };
  }

  const baseFill = jumpedPastStop ? candle.open : Math.max(candle.open, stopLossPrice);
  const fill = baseFill * (1 + slippagePercent / 100);
  return {
    triggered: true,
    jumpedPastStop,
    actionTaken: 'MARKET_SQUARE_OFF',
    exitPrice: Number(fill.toFixed(2)),
  };
}

/**
 * Rule 10: Admin-only Strategy Data Interval Error Analysis.
 * Diagnoses missing Dhan data, clamped windows, or bar-count deficits
 * for any specific strategy + timeframe interval.
 */
export function analyzeStrategyDataInterval(params: {
  strategy: Pick<Strategy, 'id' | 'name' | 'symbol' | 'segment'>;
  interval: string;
  range: string;
  dataBroker: string;
  dhanConfigured?: boolean;
  fyersConfigured?: boolean;
  fyersTokenExpired?: boolean;
  kotakConfigured?: boolean;
  cacheMeta?: {
    totalStoredBars: number;
    earliestBarTime?: string;
    latestBarTime?: string;
    hasWickAnomaly?: boolean;
  } | null;
}): AdminIntervalDiagnosticReport {
  const {
    strategy,
    interval,
    range,
    dataBroker,
    dhanConfigured,
    fyersConfigured,
    fyersTokenExpired,
    cacheMeta,
  } = params;

  const isIntradayShort = interval === '1m' || interval === '5m' || interval === '15m' || interval === '30m';
  const isHourly = interval === '1h' || interval === '4h';
  const expectedMinBars = isIntradayShort ? 200 : isHourly ? 120 : 60;
  const storedBars = cacheMeta?.totalStoredBars || 0;

  const buildReport = (
    report: Omit<
      AdminIntervalDiagnosticReport,
      'requestedInterval' | 'requestedRange' | 'severity' | 'rootCauses'
    >
  ): AdminIntervalDiagnosticReport => ({
    ...report,
    requestedInterval: interval,
    requestedRange: range,
    severity:
      report.status === 'DATA_UNAVAILABLE'
        ? 'ERROR'
        : report.status === 'DEGRADED'
        ? 'WARNING'
        : 'HEALTHY',
    rootCauses: [report.rootCause],
  });

  if (dataBroker === 'dhan' && !dhanConfigured && (!cacheMeta || storedBars === 0)) {
    return buildReport({
      strategyId: strategy.id, strategyName: strategy.name, symbol: strategy.symbol,
      interval, range, status: 'DATA_UNAVAILABLE', errorCode: 'DHAN_DATA_API_UNCONFIGURED',
      summary: 'Dhan Data APIs are not configured',
      rootCause: 'No Dhan Data API credentials are connected and no verified Dhan candle cache exists for this interval.',
      remediation: 'Subscribe to Dhan Data APIs, save the Client ID and daily Access Token in Admin → Data Manager, then test the Dhan handshake.',
      storedBars: 0, expectedMinBars,
    });
  }

  if (dataBroker === 'fyers' && (!fyersConfigured || fyersTokenExpired)) {
    if (!cacheMeta || storedBars === 0) {
      return buildReport({
        strategyId: strategy.id,
        strategyName: strategy.name,
        symbol: strategy.symbol,
        interval,
        range,
        status: 'DATA_UNAVAILABLE',
        errorCode: 'FYERS_TOKEN_EXPIRED_OR_UNCONFIGURED',
        summary: `No cached ${interval} data and Fyers token is ${fyersTokenExpired ? 'expired (06:30 AM IST)' : 'not generated'}`,
        rootCause: `Fyers API v3 daily access token is missing/expired and data/market_cache/${strategy.symbol}_${interval}.json has not been seeded yet.`,
        remediation: 'Generate today’s Fyers access token in Admin Data Hub or trigger Exchange Bridge sync to populate local disk cache.',
        storedBars: 0,
        expectedMinBars,
      });
    }
  }

  if (dataBroker === 'kotak' && (!cacheMeta || storedBars < expectedMinBars)) {
    return buildReport({
      strategyId: strategy.id,
      strategyName: strategy.name,
      symbol: strategy.symbol,
      interval,
      range,
      status: storedBars === 0 ? 'DATA_UNAVAILABLE' : 'DEGRADED',
      errorCode: 'KOTAK_NO_HISTORICAL_API',
      summary: `Kotak Neo lacks historical OHLCV API for ${strategy.symbol} (${interval})`,
      rootCause: 'Kotak Securities Neo API provides live quotes & order execution only; historical bar backfill requires Fyers v3 or Exchange Bridge routing.',
      remediation: 'Switch historical backfill routing to Fyers API v3 or click Repair / Sync Cache to populate bars from Exchange Bridge.',
      storedBars,
      expectedMinBars,
      earliestBarTime: cacheMeta?.earliestBarTime,
      latestBarTime: cacheMeta?.latestBarTime,
    });
  }

  const rangeMonths: Record<string, number> = { '5y': 60, '3y': 36, '2y': 24, '1y': 12, '6mo': 6, '3mo': 3, '2mo': 2, '1mo': 1 };
  const requestedMonths = rangeMonths[range.toLowerCase()] ?? 12;
  if (isIntradayShort && requestedMonths > 2) {
    return buildReport({
      strategyId: strategy.id, strategyName: strategy.name, symbol: strategy.symbol,
      interval, range, status: 'DEGRADED', errorCode: 'INTRADAY_HORIZON_EXCEEDED',
      summary: `${interval} history is limited to two months`,
      rootCause: `The requested ${range} window exceeds the supported intraday history for ${interval}.`,
      remediation: 'Choose a window of two months or less, or select hourly/daily candles.',
      storedBars, expectedMinBars, earliestBarTime: cacheMeta?.earliestBarTime, latestBarTime: cacheMeta?.latestBarTime,
    });
  }

  if (!cacheMeta) {
    return buildReport({
      strategyId: strategy.id,
      strategyName: strategy.name,
      symbol: strategy.symbol,
      interval,
      range,
      status: 'DATA_UNAVAILABLE',
      errorCode: 'MISSING_CACHE_FILE',
      summary: `No disk cache file for ${strategy.symbol} at ${interval}`,
      rootCause: `Incremental store file data/market_cache/${strategy.symbol}_${isIntradayShort ? '5m' : interval === '4h' ? '1h' : interval}.json does not exist yet.`,
      remediation: 'Click Sync / Repair Interval Data in Admin Diagnostics to initialize and persist historical bars for this strategy.',
      storedBars: 0,
      expectedMinBars,
    });
  }

  if (storedBars === 0) {
    return buildReport({
      strategyId: strategy.id,
      strategyName: strategy.name,
      symbol: strategy.symbol,
      interval,
      range,
      status: 'DATA_UNAVAILABLE',
      errorCode: 'EMPTY_CANDLE_SERIES',
      summary: `${strategy.symbol} (${interval}) cache file contains 0 candles`,
      rootCause: 'Upstream provider returned an empty payload or rate-limited the symbol request during cache creation.',
      remediation: 'Re-run Sync / Repair Interval Data or inspect Fyers symbol mapping in INSTRUMENT_REGISTRY.',
      storedBars: 0,
      expectedMinBars,
    });
  }

  if (cacheMeta.hasWickAnomaly) {
    return buildReport({
      strategyId: strategy.id,
      strategyName: strategy.name,
      symbol: strategy.symbol,
      interval,
      range,
      status: 'DEGRADED',
      errorCode: 'PRICE_WICK_ANOMALY',
      summary: `Corrupted multi-day OHLC wick collapse detected on ${strategy.symbol} (${interval})`,
      rootCause: 'Duplicate intraday timestamps collapsed multiple trading sessions into a single distorted High/Low range.',
      remediation: 'Purge and rebuild the affected interval file using Sync / Repair Interval Data.',
      storedBars,
      expectedMinBars,
      earliestBarTime: cacheMeta.earliestBarTime,
      latestBarTime: cacheMeta.latestBarTime,
    });
  }

  if (storedBars < expectedMinBars) {
    return buildReport({
      strategyId: strategy.id,
      strategyName: strategy.name,
      symbol: strategy.symbol,
      interval,
      range,
      status: 'DEGRADED',
      errorCode: 'INSUFFICIENT_BAR_COVERAGE',
      summary: `Only ${storedBars} bars cached (expected ≥ ${expectedMinBars})`,
      rootCause: `Partial incremental file present for ${strategy.symbol} (${interval}); historical backfill has not covered the full ${range} window.`,
      remediation: 'Trigger Incremental Append from Admin Data Diagnostics to backfill remaining historical sessions.',
      storedBars,
      expectedMinBars,
      earliestBarTime: cacheMeta.earliestBarTime,
      latestBarTime: cacheMeta.latestBarTime,
    });
  }

  return buildReport({
    strategyId: strategy.id,
    strategyName: strategy.name,
    symbol: strategy.symbol,
    interval,
    range,
    status: 'HEALTHY',
    errorCode: 'NONE',
    summary: `Verified ${storedBars.toLocaleString('en-IN')} bars (${cacheMeta.earliestBarTime || 'start'} → ${cacheMeta.latestBarTime || 'latest'})`,
    rootCause: 'No interval gaps or provider failures detected.',
    remediation: 'Data interval is healthy and ready for backtest & live execution.',
    storedBars,
    expectedMinBars,
    earliestBarTime: cacheMeta.earliestBarTime,
    latestBarTime: cacheMeta.latestBarTime,
  });
}

export const SUPPORTED_EXECUTION_BROKERS: {
  id: ExecutionBrokerProvider;
  name: string;
  protocol: string;
}[] = [
  { id: 'fyers', name: 'Fyers API v3', protocol: 'REST + TBT Socket' },
  { id: 'zerodha', name: 'Zerodha KiteConnect v3', protocol: 'KiteTicker Binary' },
  { id: 'kotak', name: 'Kotak Securities Neo', protocol: 'Neo Order API' },
  { id: 'upstox', name: 'Upstox Pro v2', protocol: 'Market Feeder v3' },
  { id: 'angelone', name: 'Angel One SmartAPI', protocol: 'SmartStream v2' },
  { id: 'dhan', name: 'DhanHQ v2', protocol: 'SuperOrder WS' },
];
