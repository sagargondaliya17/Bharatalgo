import {
  AlgoBacktestParams,
  Candle,
  IndicatorConfig,
  MarketSegment,
  OrbBreakoutConfig,
  ProductType,
  RuleCondition,
  SegmentCategory,
  Strategy,
  StrategyAdjustmentRule,
  StrategyOptionLeg,
  StrategyType,
} from '../types/trading';
import { getOfficialNseLotSize } from './calculations';

export const INDEX_SYMBOLS = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'SENSEX', 'MIDCPNIFTY'] as const;
export const STOCK_SYMBOLS = [
  'RELIANCE',
  'TATAMOTORS',
  'HDFCBANK',
  'INFY',
  'TCS',
  'ICICIBANK',
  'SBIN',
  'ITC',
] as const;

export type DatePresetKey = '1M' | '3M' | '6M' | '1Y' | '2Y' | '3Y' | '5Y';

export function formatDateInput(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function computeDateRangeFromPreset(
  preset: DatePresetKey,
  anchorEndDate: Date = new Date()
): { startDate: string; endDate: string; rangeToken: string } {
  const end = new Date(anchorEndDate.getTime());
  const start = new Date(anchorEndDate.getTime());

  switch (preset) {
    case '1M':
      start.setMonth(start.getMonth() - 1);
      return { startDate: formatDateInput(start), endDate: formatDateInput(end), rangeToken: '1mo' };
    case '3M':
      start.setMonth(start.getMonth() - 3);
      return { startDate: formatDateInput(start), endDate: formatDateInput(end), rangeToken: '3mo' };
    case '6M':
      start.setMonth(start.getMonth() - 6);
      return { startDate: formatDateInput(start), endDate: formatDateInput(end), rangeToken: '6mo' };
    case '1Y':
      start.setFullYear(start.getFullYear() - 1);
      return { startDate: formatDateInput(start), endDate: formatDateInput(end), rangeToken: '1y' };
    case '2Y':
      start.setFullYear(start.getFullYear() - 2);
      return { startDate: formatDateInput(start), endDate: formatDateInput(end), rangeToken: '2y' };
    case '3Y':
      start.setFullYear(start.getFullYear() - 3);
      return { startDate: formatDateInput(start), endDate: formatDateInput(end), rangeToken: '3y' };
    case '5Y':
    default:
      start.setFullYear(start.getFullYear() - 5);
      return { startDate: formatDateInput(start), endDate: formatDateInput(end), rangeToken: '5y' };
  }
}

export function deriveRangeFromDates(
  startDate: string,
  endDate: string,
  interval: string = '1d'
): string {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T23:59:59Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return interval === '5m' || interval === '15m' || interval === '30m' ? '1mo' : '1y';
  }

  // Span relative to today so historical backdates are also fetched from cache/broker
  const nowMs = Date.now();
  const effectiveLookbackMs = Math.max(endMs - startMs, nowMs - startMs);
  const days = Math.ceil(effectiveLookbackMs / (86400 * 1000));

  const intLower = interval.toLowerCase();
  if (intLower === '1m') {
    if (days <= 2) return '1d';
    if (days <= 6) return '5d';
    if (days <= 10) return '1wk';
    if (days <= 32) return '1mo';
    if (days <= 95) return '3mo';
    if (days <= 186) return '6mo';
    if (days <= 370) return '1y';
    if (days <= 740) return '2y';
    if (days <= 1110) return '3y';
    return '5y';
  }

  if (intLower === '5m' || intLower === '15m' || intLower === '30m') {
    if (days <= 2) return '1d';
    if (days <= 6) return '5d';
    if (days <= 10) return '1wk';
    if (days <= 32) return '1mo';
    return '2mo';
  }

  if (intLower === '1h' || intLower === '4h') {
    if (days <= 10) return '1wk';
    if (days <= 35) return '1mo';
    if (days <= 95) return '3mo';
    if (days <= 186) return '6mo';
    if (days <= 370) return '1y';
    return '2y';
  }

  if (days <= 35) return '1mo';
  if (days <= 95) return '3mo';
  if (days <= 186) return '6mo';
  if (days <= 370) return '1y';
  if (days <= 740) return '2y';
  if (days <= 1110) return '3y';
  return '5y';
}

export function filterCandlesByDateRange(
  candles: Candle[],
  startDate?: string,
  endDate?: string
): Candle[] {
  if (!candles || candles.length === 0) return [];
  if (!startDate && !endDate) return candles;

  const startMs = startDate ? Date.parse(`${startDate}T00:00:00Z`) : -Infinity;
  const endMs = endDate ? Date.parse(`${endDate}T23:59:59Z`) : Infinity;

  if (!Number.isFinite(startMs) && !Number.isFinite(endMs)) {
    return candles;
  }

  const filtered = candles.filter((c) => {
    let ts = c.timestamp;
    if (!Number.isFinite(ts) && c.time) {
      const parsed = Date.parse(c.time);
      if (Number.isFinite(parsed)) ts = parsed;
    }
    return ts >= startMs && ts <= endMs;
  });

  return filtered;
}

export function inferSegmentCategory(symbol: string, segment?: MarketSegment): SegmentCategory {
  const symUpper = (symbol || 'NIFTY').toUpperCase();
  if ((INDEX_SYMBOLS as readonly string[]).includes(symUpper) && segment !== 'EQUITY') {
    return 'INDEX_FNO';
  }
  return segment === 'EQUITY' || !(INDEX_SYMBOLS as readonly string[]).includes(symUpper)
    ? 'STOCKS_CASH_FNO'
    : 'INDEX_FNO';
}

export function createDefaultAlgoBacktestParams(
  strategy?: Partial<Strategy>,
  defaultDates?: { startDate: string; endDate: string }
): AlgoBacktestParams {
  const presetDates = defaultDates || computeDateRangeFromPreset('1Y');
  const existing = strategy?.backtestConfig;
  const symbol = (strategy?.symbol || 'NIFTY').toUpperCase();
  const segmentTab = existing?.segmentTab || inferSegmentCategory(symbol, strategy?.segment);

  const strategyMode: AlgoBacktestParams['strategyMode'] =
    existing?.strategyMode ||
    (strategy?.productType === 'NRML'
      ? 'Positional'
      : strategy?.productType === 'CNC'
      ? 'Positional'
      : 'Intraday');

  const firstAdj = strategy?.adjustmentRules?.[0];
  const isOrb = strategy?.strategyType === 'ORB_BREAKOUT' || Boolean(strategy?.orbConfig?.enabled);

  const entryTime =
    existing?.entryTime ||
    (isOrb ? strategy?.orbConfig?.rangeEndTime || '09:30' : '09:15');
  const exitTime =
    existing?.exitTime ||
    strategy?.autoSquareOffTime ||
    strategy?.orbConfig?.squareOffTime ||
    '15:15';

  const hasSlReentry =
    Boolean(firstAdj?.continuousRepeat || firstAdj?.reEntryMode === 'ASAP_SAME_RULE') ||
    Boolean(strategy?.multiLegs?.some((l) => l.reEntryMode && l.reEntryMode !== 'NONE'));

  const hasAnyLegTrigger =
    firstAdj?.triggerType === 'ANY_LEG_PRICE_REACHED' && Boolean(firstAdj.triggerValue);

  return {
    segmentTab,
    underlyingFrom: existing?.underlyingFrom || 'CASH',
    strategyMode,
    entryTime,
    exitTime,
    noReentryAfterEnabled: existing?.noReentryAfterEnabled ?? false,
    noReentryAfterTime: existing?.noReentryAfterTime || '14:45',
    stopMonitoringAfterEnabled:
      existing?.stopMonitoringAfterEnabled ?? isOrb,
    stopMonitoringAfterTime:
      existing?.stopMonitoringAfterTime ||
      (isOrb ? strategy?.orbConfig?.rangeEndTime || '09:30' : '15:14'),
    squareOffMode:
      existing?.squareOffMode ||
      (firstAdj?.actionOnTrigger === 'SQUARE_OFF_LEG' ? 'PARTIAL' : 'COMPLETE'),
    trailSlToBreakEven: existing?.trailSlToBreakEven ?? false,
    breakEvenScope: existing?.breakEvenScope || 'ALL_LEGS',
    overallStopLoss: existing?.overallStopLoss || {
      enabled: Boolean(strategy?.stopLossPercent && strategy.stopLossPercent > 0),
      type: strategy?.multiLegs?.length ? 'MAX_AMOUNT' : 'PERCENT',
      value: strategy?.multiLegs?.length ? 5000 : strategy?.stopLossPercent || 15,
    },
    overallTarget: existing?.overallTarget || {
      enabled: Boolean(strategy?.targetPercent && strategy.targetPercent > 0),
      type: strategy?.multiLegs?.length ? 'MAX_AMOUNT' : 'PERCENT',
      value: strategy?.multiLegs?.length ? 12000 : strategy?.targetPercent || 30,
    },
    overallMomentum: existing?.overallMomentum || {
      enabled: Boolean(hasAnyLegTrigger),
      type: hasAnyLegTrigger ? 'ANY_LEG_PRICE' : 'POINTS_UP',
      value: hasAnyLegTrigger ? firstAdj?.triggerValue || 30 : 0,
    },
    overallReentryOnSl: existing?.overallReentryOnSl || {
      enabled: hasSlReentry,
      mode: firstAdj?.reEntryMode === 'RE_COST' ? 'RE_COST' : 'RE_ASAP',
      maxCount: firstAdj?.maxRepeats || (firstAdj?.continuousRepeat ? 99 : 2),
    },
    overallReentryOnTarget: existing?.overallReentryOnTarget || {
      enabled: false,
      mode: 'RE_ASAP',
      maxCount: 1,
    },
    trailingOptions: existing?.trailingOptions || {
      enabled: Boolean(strategy?.trailingStopLossPercent && strategy.trailingStopLossPercent > 0),
      mode: 'LOCK',
      ifProfitReaches: strategy?.trailingStopLossPercent ? 4000 : 0,
      lockProfit: strategy?.trailingStopLossPercent ? 1500 : 0,
      increaseProfitBy: 1000,
      trailBy: 500,
    },
    startDate: existing?.startDate || presetDates.startDate,
    endDate: existing?.endDate || presetDates.endDate,
  };
}

export interface StrategyParamDraft {
  id?: string;
  name: string;
  description: string;
  promptOriginal?: string;
  symbol: string;
  segment: MarketSegment;
  timeframe: Strategy['timeframe'];
  strategyType: StrategyType;
  params: AlgoBacktestParams;
  legs: StrategyOptionLeg[];
  orbConfig?: OrbBreakoutConfig;
  indicators: IndicatorConfig[];
  entryRules: RuleCondition[];
  exitRules: RuleCondition[];
  equityShares?: number;
}

export function buildStrategyFromAlgoParams(draft: StrategyParamDraft): Strategy {
  const { params, legs, symbol, segment } = draft;
  const lotSize = getOfficialNseLotSize(symbol, segment);
  const normalizedLegs = legs.map((leg) => ({
    ...leg,
    lotSize,
    quantity: Math.max(1, leg.lots) * lotSize,
  }));

  const productType: ProductType =
    params.strategyMode === 'Intraday'
      ? 'MIS'
      : segment === 'EQUITY'
      ? 'CNC'
      : 'NRML';

  const adjustmentRules: StrategyAdjustmentRule[] = [];
  if (params.overallMomentum.enabled && params.overallMomentum.value > 0) {
    adjustmentRules.push({
      triggerType:
        params.overallMomentum.type === 'ANY_LEG_PRICE'
          ? 'ANY_LEG_PRICE_REACHED'
          : 'PORTFOLIO_MTM_LOSS',
      triggerValue: params.overallMomentum.value,
      actionOnTrigger: params.overallReentryOnSl.enabled
        ? 'SQUARE_OFF_ALL_AND_REENTER'
        : params.squareOffMode === 'PARTIAL'
        ? 'SQUARE_OFF_LEG'
        : 'SQUARE_OFF_ALL',
      reEntryMode:
        params.overallReentryOnSl.mode === 'RE_COST'
          ? 'RE_COST'
          : params.overallReentryOnSl.enabled
          ? 'ASAP_SAME_RULE'
          : 'NONE',
      continuousRepeat:
        params.overallReentryOnSl.enabled && params.overallReentryOnSl.maxCount >= 10,
      maxRepeats: params.overallReentryOnSl.maxCount,
    });
  } else if (params.overallReentryOnSl.enabled) {
    adjustmentRules.push({
      triggerType: 'PORTFOLIO_MTM_LOSS',
      triggerValue: params.overallStopLoss.enabled ? params.overallStopLoss.value : 30,
      actionOnTrigger: 'SQUARE_OFF_ALL_AND_REENTER',
      reEntryMode:
        params.overallReentryOnSl.mode === 'RE_COST' ? 'RE_COST' : 'ASAP_SAME_RULE',
      continuousRepeat: params.overallReentryOnSl.maxCount >= 10,
      maxRepeats: params.overallReentryOnSl.maxCount,
    });
  }

  const firstLeg = normalizedLegs[0];
  const stopLossPercent =
    params.overallStopLoss.enabled && params.overallStopLoss.type === 'PERCENT'
      ? params.overallStopLoss.value
      : firstLeg?.stopLossValue && firstLeg?.targetPremium
      ? Math.max(
          1,
          Math.round(
            ((firstLeg.stopLossValue - firstLeg.targetPremium) / firstLeg.targetPremium) * 100
          )
        )
      : 15;

  const targetPercent =
    params.overallTarget.enabled && params.overallTarget.type === 'PERCENT'
      ? params.overallTarget.value
      : 30;

  return {
    id: draft.id || `strat-${Date.now()}`,
    name: draft.name.trim() || `${symbol} Quant Strategy`,
    description: draft.description,
    promptOriginal: draft.promptOriginal,
    segment,
    symbol: symbol.toUpperCase(),
    timeframe: draft.timeframe,
    productType,
    strategyType: draft.strategyType,
    indicators: draft.indicators,
    entryRules: draft.entryRules,
    exitRules: draft.exitRules,
    stopLossPercent,
    targetPercent,
    trailingStopLossPercent: params.trailingOptions.enabled ? 1.5 : 0,
    autoSquareOffTime: params.exitTime || '15:15',
    equityShares: segment === 'EQUITY' ? draft.equityShares || 100 : undefined,
    fnoConfig:
      segment === 'FNO'
        ? {
            contractType: firstLeg?.optionType || 'CE',
            strikeOffset:
              firstLeg?.strikeSelection === 'ITM_1' ||
              firstLeg?.strikeSelection === 'ITM_2' ||
              firstLeg?.strikeSelection === 'OTM_1' ||
              firstLeg?.strikeSelection === 'OTM_2'
                ? firstLeg.strikeSelection
                : 'ATM',
            expiry:
              firstLeg?.expiryType === 'NEXT_WEEKLY'
                ? 'Next Weekly (+1)'
                : firstLeg?.expiryType === 'CURRENT_MONTHLY'
                ? 'Current Monthly'
                : 'Current Weekly',
            lotSize,
            numLots: firstLeg?.lots || draft.orbConfig?.lots || 2,
            quantity: (firstLeg?.lots || draft.orbConfig?.lots || 2) * lotSize,
            inputMode: 'LOTS',
          }
        : undefined,
    multiLegs: segment === 'FNO' && normalizedLegs.length > 0 ? normalizedLegs : undefined,
    orbConfig: draft.orbConfig?.enabled
      ? {
          ...draft.orbConfig,
          squareOffTime: params.exitTime || draft.orbConfig.squareOffTime,
          sameDaySquareOff: params.strategyMode === 'Intraday',
        }
      : undefined,
    adjustmentRules: adjustmentRules.length > 0 ? adjustmentRules : undefined,
    backtestConfig: params,
    createdAt: new Date().toISOString(),
  };
}
