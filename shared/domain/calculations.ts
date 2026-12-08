/**
 * Pure calculation logic & Single Canonical Instrument Registry for Indian Equities and F&O:
 * - Unified Instrument Registry (eliminates duplication across server, broker gateway, and UI)
 * - Brokerage & STT (Securities Transaction Tax) calculations
 * - Lot sizing and option strike pricing
 * - Backtesting performance analytics (Sharpe, Drawdown, Win Rate)
 * - Subscription tier limit enforcement
 */

export interface BrokerageInput {
  segment: 'EQUITY' | 'FNO';
  isOptions?: boolean;
  buyPrice: number;
  sellPrice: number;
  quantity: number;
  productType?: 'MIS' | 'CNC' | 'NRML';
  /** Local exchange trade dates, used to select the statutory F&O fee schedule. */
  buyDate?: string;
  sellDate?: string;
  transactionDate?: string;
  /** Brokerage charged per executed order side; an entry plus exit is two sides. */
  brokeragePerOrder?: number;
}

export interface BrokerageBreakdown {
  brokerage: number;
  stt: number;
  exchangeTurnoverCharges: number;
  gst: number;
  sebiCharges: number;
  stampDuty: number;
  totalCharges: number;
  grossPnl: number;
  netPnl: number;
  scheduleId?: string;
  usesEstimatedLegacyExchangeRates?: boolean;
}

interface FnoChargeRates {
  id: string;
  optionSttRate: number;
  futureSttRate: number;
  optionExchangeRate: number;
  futureExchangeRate: number;
  optionStampDutyRate: number;
  futureStampDutyRate: number;
  sebiTurnoverRate: number;
  gstRate: number;
  usesEstimatedLegacyExchangeRates: boolean;
}

const FNO_UNIFORM_EXCHANGE_CHARGES_FROM = '2024-10-01';
const FNO_STT_REVISION_FROM = '2026-04-01';

function normalizeTradeDate(date?: string): string {
  const match = date?.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match && !Number.isNaN(Date.parse(`${match[1]}T00:00:00Z`))) return match[1];
  const istMatch = date?.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (istMatch) return `${istMatch[3]}-${istMatch[2]}-${istMatch[1]}`;
  return new Date().toISOString().slice(0, 10);
}

function fnoChargeRatesForDate(date: string): FnoChargeRates {
  const uniformNseRatesApply = date >= FNO_UNIFORM_EXCHANGE_CHARGES_FROM;
  const revisedSttApplies = date >= FNO_STT_REVISION_FROM;
  return {
    id: `${uniformNseRatesApply ? 'NSE_UNIFORM_2024_10' : 'LEGACY_EXCHANGE_ESTIMATE'}${revisedSttApplies ? '_STT_2026_04' : '_STT_PRE_2026_04'}`,
    optionSttRate: revisedSttApplies ? 0.0015 : 0.001,
    futureSttRate: revisedSttApplies ? 0.0005 : 0.0002,
    // NSE 2024/09 circular: ₹35.03 per lakh of option premium and ₹1.73
    // per lakh of futures turnover from 2024-10-01. Earlier member charges
    // were volume-tiered, so the retained application default is an estimate.
    optionExchangeRate: uniformNseRatesApply ? 0.0003503 : 0.0005,
    futureExchangeRate: uniformNseRatesApply ? 0.0000173 : 0.00002,
    optionStampDutyRate: 0.00003,
    futureStampDutyRate: 0.00002,
    sebiTurnoverRate: 0.000001,
    gstRate: 0.18,
    usesEstimatedLegacyExchangeRates: !uniformNseRatesApply,
  };
}

/** The platform has one supported market-data provider. Execution brokers are separate. */
export type DataBrokerProvider = 'dhan' | 'fyers' | 'kotak' | 'yahoo';

export interface CanonicalInstrumentMeta {
  symbol: string;
  name: string;
  segment: 'EQUITY' | 'FNO';
  yahooSymbol: string;
  fyersSymbol: string;
  kotakToken: string;
  kotakExchange: string;
  lotSize: number;
  strikeStep: number;
  seedPrice: number;
  seedPrevClose: number;
  seedHigh: number;
  seedLow: number;
  seedOpen: number;
  seedVolume: string;
}

export const INSTRUMENT_REGISTRY: Record<string, CanonicalInstrumentMeta> = {
  NIFTY: {
    symbol: 'NIFTY',
    name: 'NIFTY 50 Index',
    segment: 'FNO',
    yahooSymbol: '^NSEI',
    fyersSymbol: 'NSE:NIFTY50-INDEX',
    kotakToken: '26000',
    kotakExchange: 'nse_cm',
    lotSize: 65, // NIFTY lot size = 65
    strikeStep: 50,
    seedPrice: 24862.40,
    seedPrevClose: 24720.25,
    seedHigh: 24895.00,
    seedLow: 24710.20,
    seedOpen: 24730.00,
    seedVolume: '24.8M',
  },
  BANKNIFTY: {
    symbol: 'BANKNIFTY',
    name: 'NIFTY Bank Index',
    segment: 'FNO',
    yahooSymbol: '^NSEBANK',
    fyersSymbol: 'NSE:NIFTYBANK-INDEX',
    kotakToken: '26009',
    kotakExchange: 'nse_cm',
    lotSize: 30, // BANKNIFTY lot size = 30
    strikeStep: 100,
    seedPrice: 52410.80,
    seedPrevClose: 52523.30,
    seedHigh: 52680.00,
    seedLow: 52310.40,
    seedOpen: 52550.00,
    seedVolume: '14.2M',
  },
  FINNIFTY: {
    symbol: 'FINNIFTY',
    name: 'Nifty Financial Services',
    segment: 'FNO',
    yahooSymbol: 'NIFTY_FIN_SERVICE.NS',
    fyersSymbol: 'NSE:FINNIFTY-INDEX',
    kotakToken: '26037',
    kotakExchange: 'nse_cm',
    lotSize: 60, // FINNIFTY lot size = 60
    strikeStep: 50,
    seedPrice: 24115.60,
    seedPrevClose: 24047.30,
    seedHigh: 24190.00,
    seedLow: 24040.00,
    seedOpen: 24060.00,
    seedVolume: '8.4M',
  },
  SENSEX: {
    symbol: 'SENSEX',
    name: 'BSE SENSEX 30 Index',
    segment: 'FNO',
    yahooSymbol: '^BSESN',
    fyersSymbol: 'BSE:SENSEX-INDEX',
    kotakToken: '1',
    kotakExchange: 'bse_cm',
    lotSize: 20, // SENSEX lot size = 20
    strikeStep: 100,
    seedPrice: 81220.50,
    seedPrevClose: 80980.20,
    seedHigh: 81350.00,
    seedLow: 80920.00,
    seedOpen: 81050.00,
    seedVolume: '18.1M',
  },
  RELIANCE: {
    symbol: 'RELIANCE',
    name: 'Reliance Industries Ltd.',
    segment: 'EQUITY',
    yahooSymbol: 'RELIANCE.NS',
    fyersSymbol: 'NSE:RELIANCE-EQ',
    kotakToken: '2885',
    kotakExchange: 'nse_cm',
    lotSize: 250,
    strikeStep: 20,
    seedPrice: 2948.50,
    seedPrevClose: 2914.30,
    seedHigh: 2962.00,
    seedLow: 2915.00,
    seedOpen: 2920.00,
    seedVolume: '4.8M',
  },
  HDFCBANK: {
    symbol: 'HDFCBANK',
    name: 'HDFC Bank Ltd.',
    segment: 'EQUITY',
    yahooSymbol: 'HDFCBANK.NS',
    fyersSymbol: 'NSE:HDFCBANK-EQ',
    kotakToken: '1333',
    kotakExchange: 'nse_cm',
    lotSize: 550,
    strikeStep: 20,
    seedPrice: 1682.10,
    seedPrevClose: 1688.50,
    seedHigh: 1695.00,
    seedLow: 1675.20,
    seedOpen: 1690.00,
    seedVolume: '8.9M',
  },
  TATAMOTORS: {
    symbol: 'TATAMOTORS',
    name: 'Tata Motors Ltd. (TMCV)',
    segment: 'EQUITY',
    yahooSymbol: 'TMCV.NS',
    fyersSymbol: 'NSE:TATAMOTORS-EQ',
    kotakToken: '3456',
    kotakExchange: 'nse_cm',
    lotSize: 575,
    strikeStep: 10,
    seedPrice: 968.75,
    seedPrevClose: 950.35,
    seedHigh: 974.50,
    seedLow: 951.00,
    seedOpen: 952.00,
    seedVolume: '11.2M',
  },
  ICICIBANK: {
    symbol: 'ICICIBANK',
    name: 'ICICI Bank Ltd.',
    segment: 'EQUITY',
    yahooSymbol: 'ICICIBANK.NS',
    fyersSymbol: 'NSE:ICICIBANK-EQ',
    kotakToken: '4963',
    kotakExchange: 'nse_cm',
    lotSize: 700,
    strikeStep: 10,
    seedPrice: 1238.40,
    seedPrevClose: 1229.80,
    seedHigh: 1245.00,
    seedLow: 1228.00,
    seedOpen: 1230.00,
    seedVolume: '6.5M',
  },
  TCS: {
    symbol: 'TCS',
    name: 'Tata Consultancy Services',
    segment: 'EQUITY',
    yahooSymbol: 'TCS.NS',
    fyersSymbol: 'NSE:TCS-EQ',
    kotakToken: '11536',
    kotakExchange: 'nse_cm',
    lotSize: 175,
    strikeStep: 50,
    seedPrice: 4125.00,
    seedPrevClose: 4147.00,
    seedHigh: 4160.00,
    seedLow: 4110.00,
    seedOpen: 4150.00,
    seedVolume: '1.9M',
  },
  INFY: {
    symbol: 'INFY',
    name: 'Infosys Ltd.',
    segment: 'EQUITY',
    yahooSymbol: 'INFY.NS',
    fyersSymbol: 'NSE:INFY-EQ',
    kotakToken: '1594',
    kotakExchange: 'nse_cm',
    lotSize: 400,
    strikeStep: 20,
    seedPrice: 1892.30,
    seedPrevClose: 1878.20,
    seedHigh: 1904.00,
    seedLow: 1878.00,
    seedOpen: 1880.00,
    seedVolume: '4.1M',
  },
};

export const LOT_SIZES: Record<string, number> = {
  ...Object.fromEntries(Object.entries(INSTRUMENT_REGISTRY).map(([k, v]) => [k, v.lotSize])),
  MIDCPNIFTY: 120, // Official NSE lot size (SEBI Circular 2024)
  NIFTYNXT50: 25,
  SENSEX: 20, // BSE SENSEX lot size = 20
  SBIN: 750,
  BHARTIARTL: 475,
  ITC: 1600,
  KOTAKBANK: 400,
  LT: 175,
  AXISBANK: 625,
};

/**
 * Returns official exchange lot size.
 * In NSE Cash Equity segment, lot size is strictly 1 share (traders trade 1, 10, 50, etc.).
 * In F&O Derivatives, contract lot sizes apply (e.g. NIFTY=65, BANKNIFTY=30, FINNIFTY=60, SENSEX=20, MIDCPNIFTY=120).
 */
export function getOfficialNseLotSize(symbol: string, segment: 'EQUITY' | 'FNO' = 'FNO'): number {
  if (segment === 'EQUITY') return 1;
  const sym = (symbol || '').toUpperCase().replace(/\.NS$/, '').replace(/^NSE:/, '').replace(/^BSE:/, '');
  if (sym === 'NIFTY' || sym === 'NIFTY 50' || sym === '^NSEI') return 65;
  if (sym === 'BANKNIFTY' || sym === 'NIFTY BANK' || sym === '^NSEBANK') return 30;
  if (sym === 'FINNIFTY' || sym === 'NIFTY_FIN_SERVICE') return 60;
  if (sym === 'SENSEX' || sym === '^BSESN' || sym === 'BSE_SENSEX') return 20;
  if (sym === 'MIDCPNIFTY' || sym === 'NIFTY_MID_SELECT') return 120;
  if (sym === 'NIFTYNXT50') return 25;
  return LOT_SIZES[sym] || 1;
}

/**
 * Bidirectional Lots <-> Quantity calculation helper
 */
export function calculateQuantityAndLots(
  value: number,
  source: 'LOTS' | 'QUANTITY',
  lotSize: number
): { lots: number; quantity: number } {
  const safeLot = Math.max(1, lotSize);
  if (source === 'LOTS') {
    const lots = Math.max(1, Math.round(value || 1));
    return { lots, quantity: lots * safeLot };
  } else {
    const quantity = Math.max(1, Math.round(value || safeLot));
    const lots = Math.max(1, Math.round(quantity / safeLot));
    return { lots, quantity };
  }
}

export const STRIKE_STEPS: Record<string, number> = {
  ...Object.fromEntries(Object.entries(INSTRUMENT_REGISTRY).map(([k, v]) => [k, v.strikeStep])),
  MIDCPNIFTY: 25,
  SBIN: 10,
};

export const YAHOO_SYMBOL_MAP: Record<string, string> = Object.fromEntries(
  Object.entries(INSTRUMENT_REGISTRY).map(([k, v]) => [k, v.yahooSymbol])
);

export const FYERS_SYMBOL_MAP: Record<string, string> = Object.fromEntries(
  Object.entries(INSTRUMENT_REGISTRY).map(([k, v]) => [k, v.fyersSymbol])
);

export const KOTAK_SCRIP_TOKENS: Record<string, { token: string; exchange: string; name: string }> =
  Object.fromEntries(
    Object.entries(INSTRUMENT_REGISTRY).map(([k, v]) => [
      k,
      { token: v.kotakToken, exchange: v.kotakExchange, name: v.name },
    ])
  );

/**
 * Calculates Indian regulatory charges & brokerages (Zerodha/Groww benchmark)
 */
export function calculateIndianCharges(input: BrokerageInput): BrokerageBreakdown {
  const { segment, isOptions, buyPrice, sellPrice, quantity, productType = 'MIS' } = input;
  const buyTurnover = buyPrice * quantity;
  const sellTurnover = sellPrice * quantity;
  const totalTurnover = buyTurnover + sellTurnover;
  const grossPnl = sellTurnover - buyTurnover;

  let brokerage = 0;
  let stt = 0;
  let stampDuty = 0;
  let exchangeTurnover = 0;
  let scheduleId: string | undefined;
  let usesEstimatedLegacyExchangeRates = false;

  if (segment === 'EQUITY') {
    if (productType === 'CNC') {
      brokerage = 0;
      stt = (buyTurnover + sellTurnover) * 0.001;
      stampDuty = buyTurnover * 0.00015;
      exchangeTurnover = totalTurnover * 0.0000345;
    } else {
      brokerage = Math.min(20, buyTurnover * 0.0003) + Math.min(20, sellTurnover * 0.0003);
      stt = sellTurnover * 0.00025;
      stampDuty = buyTurnover * 0.00003;
      exchangeTurnover = totalTurnover * 0.0000345;
    }
  } else {
    const buyDate = normalizeTradeDate(input.buyDate || input.transactionDate);
    const sellDate = normalizeTradeDate(input.sellDate || input.transactionDate);
    const buyRates = fnoChargeRatesForDate(buyDate);
    const sellRates = fnoChargeRatesForDate(sellDate);
    const perOrderBrokerage = Math.max(0, Number.isFinite(input.brokeragePerOrder) ? input.brokeragePerOrder! : 20);
    brokerage = perOrderBrokerage * 2;

    if (isOptions) {
      stt = sellTurnover * sellRates.optionSttRate;
      stampDuty = buyTurnover * buyRates.optionStampDutyRate;
      exchangeTurnover = buyTurnover * buyRates.optionExchangeRate + sellTurnover * sellRates.optionExchangeRate;
    } else {
      stt = sellTurnover * sellRates.futureSttRate;
      stampDuty = buyTurnover * buyRates.futureStampDutyRate;
      exchangeTurnover = buyTurnover * buyRates.futureExchangeRate + sellTurnover * sellRates.futureExchangeRate;
    }

    const sebi = buyTurnover * buyRates.sebiTurnoverRate + sellTurnover * sellRates.sebiTurnoverRate;
    const gst = (brokerage + exchangeTurnover + sebi) * sellRates.gstRate;
    const rounded = {
      brokerage: Number(brokerage.toFixed(2)),
      stt: Number(stt.toFixed(2)),
      exchangeTurnoverCharges: Number(exchangeTurnover.toFixed(2)),
      gst: Number(gst.toFixed(2)),
      sebiCharges: Number(sebi.toFixed(2)),
      stampDuty: Number(stampDuty.toFixed(2)),
    };
    const totalCharges = Number(Object.values(rounded).reduce((total, value) => total + value, 0).toFixed(2));
    const netPnl = Number((grossPnl - totalCharges).toFixed(2));
    scheduleId = [...new Set([buyRates.id, sellRates.id])].join('+');
    usesEstimatedLegacyExchangeRates = buyRates.usesEstimatedLegacyExchangeRates || sellRates.usesEstimatedLegacyExchangeRates;

    return {
      ...rounded,
      totalCharges,
      grossPnl: Number(grossPnl.toFixed(2)),
      netPnl,
      scheduleId,
      usesEstimatedLegacyExchangeRates,
    };
  }

  const sebiCharges = totalTurnover * 0.000001;
  const gst = (brokerage + exchangeTurnover + sebiCharges) * 0.18;

  const rounded = {
    brokerage: Number(brokerage.toFixed(2)),
    stt: Number(stt.toFixed(2)),
    exchangeTurnoverCharges: Number(exchangeTurnover.toFixed(2)),
    gst: Number(gst.toFixed(2)),
    sebiCharges: Number(sebiCharges.toFixed(2)),
    stampDuty: Number(stampDuty.toFixed(2)),
  };
  const totalCharges = Number(Object.values(rounded).reduce((total, value) => total + value, 0).toFixed(2));
  const netPnl = Number((grossPnl - totalCharges).toFixed(2));

  return {
    ...rounded,
    totalCharges,
    grossPnl: Number(grossPnl.toFixed(2)),
    netPnl,
    scheduleId,
    usesEstimatedLegacyExchangeRates,
  };
}

/**
 * Calculates ATM/ITM/OTM strike for F&O instruments
 */
export function calculateOptionStrike(
  symbol: string,
  spotPrice: number,
  contractType: 'CE' | 'PE',
  offset: 'ATM' | 'ITM_1' | 'ITM_2' | 'OTM_1' | 'OTM_2'
): number {
  const step = STRIKE_STEPS[symbol] || 50;
  const atmStrike = Math.round(spotPrice / step) * step;

  let stepsOffset = 0;
  switch (offset) {
    case 'ATM':
      stepsOffset = 0;
      break;
    case 'ITM_1':
      stepsOffset = contractType === 'CE' ? -1 : 1;
      break;
    case 'ITM_2':
      stepsOffset = contractType === 'CE' ? -2 : 2;
      break;
    case 'OTM_1':
      stepsOffset = contractType === 'CE' ? 1 : -1;
      break;
    case 'OTM_2':
      stepsOffset = contractType === 'CE' ? 2 : -2;
      break;
  }

  return atmStrike + stepsOffset * step;
}

/**
 * Approximates Black-Scholes simulated premium for Indian Index / Stock options
 */
export function estimateOptionPremium(
  spotPrice: number,
  strikePrice: number,
  contractType: 'CE' | 'PE',
  daysToExpiry: number = 3,
  iv: number = 0.14
): number {
  const intrinsic =
    contractType === 'CE'
      ? Math.max(0, spotPrice - strikePrice)
      : Math.max(0, strikePrice - spotPrice);

  const timeFactor = Math.sqrt(Math.max(0.1, daysToExpiry) / 365);
  const timeValue = spotPrice * iv * 0.4 * timeFactor;

  const moneyness = Math.abs(spotPrice - strikePrice) / (spotPrice * iv * timeFactor || 1);
  const damping = Math.exp(-0.5 * moneyness * moneyness);

  const estimatedPremium = intrinsic + timeValue * damping;
  return Math.max(0.5, Number(estimatedPremium.toFixed(2)));
}

/**
 * Computes institution-grade backtest metrics from a series of trade P&Ls
 */
export function calculateBacktestMetrics(
  initialCapital: number,
  trades: { netPnl: number; grossPnl?: number; brokerageAndTaxes?: number; timestamp?: string; entryTime?: string; exitTime?: string }[],
  customEquityCurve?: { timestamp: string; equity: number; drawdown: number }[]
): {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  netProfit: number;
  netProfitPercent: number;
  profitFactor: number;
  sharpeRatio: number;
  maxDrawdown: number;
  maxDrawdownPercent: number;
  averageTradePnl: number;
  grossPnl: number;
  totalCharges: number;
  averageWinningTrade: number;
  averageLosingTrade: number;
  largestWin: number;
  largestLoss: number;
  expectancy: number;
  rewardRiskRatio: number;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  averageTradeDurationMinutes: number;
  dailyPerformance: Array<{ period: string; netPnl: number; equity: number }>;
  monthlyPerformance: Array<{ period: string; netPnl: number }>;
  yearlyPerformance: Array<{ period: string; netPnl: number }>;
  equityCurve: { timestamp: string; equity: number; drawdown: number }[];
} {
  const emptyPerformance = {
    grossPnl: 0, totalCharges: 0, averageWinningTrade: 0, averageLosingTrade: 0,
    largestWin: 0, largestLoss: 0, expectancy: 0, rewardRiskRatio: 0,
    maxConsecutiveWins: 0, maxConsecutiveLosses: 0, averageTradeDurationMinutes: 0,
    dailyPerformance: [] as Array<{ period: string; netPnl: number; equity: number }>,
    monthlyPerformance: [] as Array<{ period: string; netPnl: number }>,
    yearlyPerformance: [] as Array<{ period: string; netPnl: number }>,
  };
  if (trades.length === 0) {
    return {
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
      ...emptyPerformance,
      equityCurve: customEquityCurve || [{ timestamp: new Date().toISOString(), equity: initialCapital, drawdown: 0 }],
    };
  }

  let totalWinPnl = 0;
  let totalLossPnl = 0;
  let grossProfit = 0;
  let totalCharges = 0;
  let winningTrades = 0;
  let losingTrades = 0;
  let largestWin = 0;
  let largestLoss = 0;
  let currentWinStreak = 0;
  let currentLossStreak = 0;
  let maxConsecutiveWins = 0;
  let maxConsecutiveLosses = 0;

  let currentEquity = initialCapital;
  let peakEquity = initialCapital;
  let maxDrawdown = 0;
  let maxDrawdownPercent = 0;

  const dailyPnls = new Map<string, { netPnl: number; timestamp: string; sequence: number }>();
  const durations: number[] = [];
  const parseTradeDate = (value?: string) => {
    if (!value) return null;
    const isoDate = value.match(/^(\d{4}-\d{2}-\d{2})/);
    return isoDate?.[1] || null;
  };
  const parseTradeTimestamp = (value?: string) => {
    if (!value) return null;
    const ist = value.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?(?:\s*IST)?$/);
    const parsed = ist
      ? Date.parse(ist[1] + 'T' + ist[2] + ':' + (ist[3] || '00') + '+05:30')
      : Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  };

  trades.forEach((trade, idx) => {
    const pnl = trade.netPnl;
    currentEquity += pnl;
    grossProfit += Number(trade.grossPnl ?? pnl);
    totalCharges += Number(trade.brokerageAndTaxes ?? Math.max(0, Number(trade.grossPnl ?? pnl) - pnl));

    if (pnl > 0) {
      winningTrades++;
      totalWinPnl += pnl;
      largestWin = Math.max(largestWin, pnl);
      currentWinStreak++;
      currentLossStreak = 0;
      maxConsecutiveWins = Math.max(maxConsecutiveWins, currentWinStreak);
    } else if (pnl < 0) {
      losingTrades++;
      totalLossPnl += Math.abs(pnl);
      largestLoss = Math.min(largestLoss, pnl);
      currentLossStreak++;
      currentWinStreak = 0;
      maxConsecutiveLosses = Math.max(maxConsecutiveLosses, currentLossStreak);
    } else {
      currentWinStreak = 0;
      currentLossStreak = 0;
    }

    const start = parseTradeTimestamp(trade.entryTime);
    const end = parseTradeTimestamp(trade.exitTime);
    if (start !== null && end !== null && end >= start) durations.push((end - start) / 60_000);
    const date = parseTradeDate(trade.exitTime || trade.timestamp);
    const dayKey = date || ('undated-' + String(idx).padStart(8, '0'));
    const currentDay = dailyPnls.get(dayKey);
    dailyPnls.set(dayKey, {
      netPnl: (currentDay?.netPnl || 0) + pnl,
      timestamp: currentDay?.timestamp || trade.exitTime || trade.timestamp || new Date(Date.now() + idx).toISOString(),
      sequence: currentDay?.sequence ?? idx,
    });

    if (currentEquity > peakEquity) {
      peakEquity = currentEquity;
    }

    const currentDrawdown = peakEquity - currentEquity;
    const currentDrawdownPct = peakEquity > 0 ? (currentDrawdown / peakEquity) * 100 : 0;

    if (currentDrawdown > maxDrawdown) {
      maxDrawdown = currentDrawdown;
      maxDrawdownPercent = currentDrawdownPct;
    }

  });

  const totalTrades = trades.length;
  const winRate = Number(((winningTrades / totalTrades) * 100).toFixed(1));
  const netProfit = Number((currentEquity - initialCapital).toFixed(2));
  const netProfitPercent = Number(((netProfit / initialCapital) * 100).toFixed(2));
  const averageTradePnl = totalTrades > 0 ? Number((netProfit / totalTrades).toFixed(2)) : 0;
  const averageWinningTrade = winningTrades ? Number((totalWinPnl / winningTrades).toFixed(2)) : 0;
  const averageLosingTrade = losingTrades ? Number((-totalLossPnl / losingTrades).toFixed(2)) : 0;
  const profitFactor =
    totalLossPnl > 0
      ? Number((totalWinPnl / totalLossPnl).toFixed(2))
      : totalWinPnl > 0
      ? 99.9
      : 0;

  const orderedDays = [...dailyPnls.entries()].sort(([a], [b]) => a.localeCompare(b));
  let dailyEquity = initialCapital;
  const dailyPerformance = orderedDays.map(([period, day]) => {
    dailyEquity += day.netPnl;
    return { period, netPnl: Number(day.netPnl.toFixed(2)), equity: Number(dailyEquity.toFixed(2)) };
  });
  const calendarAggregate = (length: 4 | 7) => {
    const totals = new Map<string, number>();
    for (const day of dailyPerformance) {
      if (day.period.startsWith('undated-')) continue;
      const key = day.period.slice(0, length);
      totals.set(key, (totals.get(key) || 0) + day.netPnl);
    }
    return [...totals.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([period, pnl]) => ({ period, netPnl: Number(pnl.toFixed(2)) }));
  };
  const datedPerformance = dailyPerformance.filter((day) => !day.period.startsWith('undated-'));
  const returns = datedPerformance.map((day, index) => {
    const previousEquity = index === 0 ? initialCapital : datedPerformance[index - 1].equity;
    return previousEquity > 0 ? day.netPnl / previousEquity : 0;
  });
  const meanReturn = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance =
    returns.reduce((sum, r) => sum + Math.pow(r - meanReturn, 2), 0) /
    (returns.length > 1 ? returns.length - 1 : 1);
  const stdDev = Math.sqrt(variance);
  const riskFreePerDay = Math.pow(1 + 0.065, 1 / 252) - 1;
  const sharpeRatio =
    stdDev > 0 ? Number((((meanReturn - riskFreePerDay) / stdDev) * Math.sqrt(252)).toFixed(2)) : 0;
  const defaultEquityCurve: { timestamp: string; equity: number; drawdown: number }[] = [
    { timestamp: orderedDays[0]?.[1].timestamp || new Date().toISOString(), equity: initialCapital, drawdown: 0 },
  ];
  let runningPeak = initialCapital;
  dailyPerformance.forEach((day) => {
    runningPeak = Math.max(runningPeak, day.equity);
    defaultEquityCurve.push({
      timestamp: day.period,
      equity: day.equity,
      drawdown: Number((runningPeak - day.equity).toFixed(2)),
    });
  });

  return {
    totalTrades,
    winningTrades,
    losingTrades,
    winRate,
    netProfit,
    netProfitPercent,
    profitFactor,
    sharpeRatio,
    maxDrawdown: Number(maxDrawdown.toFixed(2)),
    maxDrawdownPercent: Number(maxDrawdownPercent.toFixed(2)),
    averageTradePnl,
    grossPnl: Number(grossProfit.toFixed(2)),
    totalCharges: Number(totalCharges.toFixed(2)),
    averageWinningTrade,
    averageLosingTrade,
    largestWin: Number(largestWin.toFixed(2)),
    largestLoss: Number(largestLoss.toFixed(2)),
    expectancy: averageTradePnl,
    rewardRiskRatio: averageLosingTrade < 0 && averageWinningTrade > 0
      ? Number((averageWinningTrade / Math.abs(averageLosingTrade)).toFixed(2)) : 0,
    maxConsecutiveWins,
    maxConsecutiveLosses,
    averageTradeDurationMinutes: durations.length
      ? Number((durations.reduce((sum, duration) => sum + duration, 0) / durations.length).toFixed(2)) : 0,
    dailyPerformance,
    monthlyPerformance: calendarAggregate(7),
    yearlyPerformance: calendarAggregate(4),
    equityCurve: customEquityCurve && customEquityCurve.length > 0 ? customEquityCurve : defaultEquityCurve,
  };
}

/**
 * Resolves F&O option strikes, option premium, and position quantities cleanly
 */
export function resolveFnoContractDetails(
  stratSymbol: string,
  spotPrice: number,
  fnoConfig?: {
    contractType: 'CE' | 'PE' | 'FUT';
    strikeOffset: 'ATM' | 'ITM_1' | 'ITM_2' | 'OTM_1' | 'OTM_2';
    lotSize?: number;
    numLots?: number;
    quantity?: number;
  }
): {
  contractDisplay: string;
  initialPrice: number;
  quantity: number;
} {
  const lotSize = fnoConfig?.lotSize || getOfficialNseLotSize(stratSymbol, 'FNO');
  const numLots = fnoConfig?.numLots || 1;
  const quantity = fnoConfig?.quantity || (lotSize * numLots);

  if (!fnoConfig || fnoConfig.contractType === 'FUT') {
    return {
      contractDisplay: `${stratSymbol} FUT`,
      initialPrice: spotPrice,
      quantity,
    };
  }

  const type = fnoConfig.contractType === 'PE' ? 'PE' : 'CE';
  const strike = calculateOptionStrike(stratSymbol, spotPrice, type, fnoConfig.strikeOffset);
  const initialPrice = estimateOptionPremium(spotPrice, strike, type);

  return {
    contractDisplay: `${stratSymbol} ${strike} ${type}`,
    initialPrice,
    quantity,
  };
}

/**
 * Synthesizes a valid Strategy object from an AI suggestion
 */
export function createStrategyFromSuggestion(suggestion: {
  symbol: string;
  segment: 'EQUITY' | 'FNO';
  tradeType: string;
  confidenceScore: number;
  technicalThesis: string;
  contractDisplay: string;
}) {
  const isFno = suggestion.segment === 'FNO';
  const defaultLotSize = getOfficialNseLotSize(suggestion.symbol, isFno ? 'FNO' : 'EQUITY');
  return {
    id: `strat-sug-${Date.now()}`,
    name: `${suggestion.symbol} AI ${suggestion.tradeType} (${suggestion.confidenceScore}% Conf)`,
    description: suggestion.technicalThesis,
    segment: suggestion.segment,
    symbol: suggestion.symbol,
    timeframe: (isFno ? '5m' : '1D') as '5m' | '1D',
    productType: (isFno ? 'MIS' : 'CNC') as 'MIS' | 'CNC',
    indicators: [
      { type: 'EMA' as const, period: 9 },
      { type: 'EMA' as const, period: 21 },
      { type: 'VWAP' as const, period: 1 },
    ],
    entryRules: [
      { id: '1', indicatorA: 'EMA_9', operator: 'CROSSES_ABOVE' as const, indicatorB: 'EMA_21' },
    ],
    exitRules: [],
    stopLossPercent: 1.5,
    targetPercent: 3.5,
    fnoConfig: isFno
      ? {
          contractType: (suggestion.contractDisplay.includes('PE') ? 'PE' : 'CE') as 'CE' | 'PE' | 'FUT',
          strikeOffset: 'ATM' as const,
          expiry: 'Current Weekly',
          lotSize: defaultLotSize,
          numLots: 2,
          quantity: defaultLotSize * 2,
        }
      : undefined,
    equityShares: !isFno ? 100 : undefined,
    createdAt: new Date().toISOString(),
  };
}

export interface TierCapabilities {
  tier: 'free' | 'pro' | 'elite';
  label: string;
  displayName: string;
  monthlyPriceINR: number;
  maxActiveBots: number;
  allowedDailyRanges: string[];
  allowHourlyBacktest: boolean;
  allowAiStrategyBuilder: boolean;
  allowHighConfidenceSignals: boolean;
  allowCsvExport: boolean;
  allowTickByTickSimulation: boolean;
  allowQuantAnalyticsLab: boolean;
  allowLiveBrokerDeploy: boolean;
}

export const TIER_CAPABILITIES: Record<'free' | 'pro' | 'elite', TierCapabilities> = {
  free: {
    tier: 'free',
    label: 'Starter (Free)',
    displayName: 'Starter (Free)',
    monthlyPriceINR: 0,
    maxActiveBots: 2,
    allowedDailyRanges: ['1mo', '3mo', '6mo'],
    allowHourlyBacktest: false,
    allowAiStrategyBuilder: false,
    allowHighConfidenceSignals: false,
    allowCsvExport: false,
    allowTickByTickSimulation: false,
    allowQuantAnalyticsLab: false,
    allowLiveBrokerDeploy: false,
  },
  pro: {
    tier: 'pro',
    label: 'Pro Trader',
    displayName: 'Pro Trader',
    monthlyPriceINR: 1499,
    maxActiveBots: 10,
    allowedDailyRanges: ['1mo', '3mo', '6mo', '1y', '3y', '5y'],
    allowHourlyBacktest: true,
    allowAiStrategyBuilder: true,
    allowHighConfidenceSignals: true,
    allowCsvExport: true,
    allowTickByTickSimulation: false,
    allowQuantAnalyticsLab: false,
    allowLiveBrokerDeploy: false,
  },
  elite: {
    tier: 'elite',
    label: 'Quant Elite',
    displayName: 'Quant Elite',
    monthlyPriceINR: 3499,
    maxActiveBots: 999,
    allowedDailyRanges: ['1mo', '3mo', '6mo', '1y', '3y', '5y'],
    allowHourlyBacktest: true,
    allowAiStrategyBuilder: true,
    allowHighConfidenceSignals: true,
    allowCsvExport: true,
    allowTickByTickSimulation: true,
    allowQuantAnalyticsLab: true,
    allowLiveBrokerDeploy: true,
  },
};

export function getTierCapabilities(tier: 'free' | 'pro' | 'elite'): TierCapabilities {
  return TIER_CAPABILITIES[tier] || TIER_CAPABILITIES.free;
}

/**
 * Validates whether user is allowed to deploy an additional paper bot based on tier
 */
export function canUserDeployBot(
  currentActiveBots: number,
  tier: 'free' | 'pro' | 'elite'
): { allowed: boolean; reason?: string } {
  const caps = getTierCapabilities(tier);
  if (currentActiveBots >= caps.maxActiveBots) {
    if (tier === 'free') {
      return {
        allowed: false,
        reason: `Starter Free tier is limited to ${caps.maxActiveBots} active paper bots. Upgrade to Pro (10 bots) or Quant Elite (Unlimited).`,
      };
    }
    return {
      allowed: false,
      reason: `Pro tier is limited to ${caps.maxActiveBots} active paper bots. Upgrade to Quant Elite for unlimited bots.`,
    };
  }
  return { allowed: true };
}

/**
 * Formats a Date, timestamp, or ISO string strictly into Indian Standard Time (IST - UTC+5:30)
 * in 24-hour format: "DD/MM/YYYY HH:mm:ss IST"
 */
export function formatToIST(dateOrTimestamp: Date | number | string): string {
  if (!dateOrTimestamp) return '-';
  const d = new Date(dateOrTimestamp);
  if (isNaN(d.getTime())) return String(dateOrTimestamp);

  // Using UTC offset manipulation ensures exact 24hr IST representation across all browser and server environments
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istDate = new Date(d.getTime() + istOffsetMs);

  const pad = (n: number) => n.toString().padStart(2, '0');
  const day = pad(istDate.getUTCDate());
  const month = pad(istDate.getUTCMonth() + 1);
  const year = istDate.getUTCFullYear();
  const hours = pad(istDate.getUTCHours());
  const minutes = pad(istDate.getUTCMinutes());
  const seconds = pad(istDate.getUTCSeconds());

  return `${day}/${month}/${year} ${hours}:${minutes}:${seconds} IST`;
}

