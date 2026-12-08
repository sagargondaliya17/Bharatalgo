/**
 * Portfolio Backtesting & Day-Heatmap Matrix Engine (Stockmock & AlgoTest parity)
 */

import { calculateBlackScholes } from './blackScholes.js';
import type { OptionStrategyLeg } from './optionsAdjustmentEngine.js';
import { formatToIST } from './calculations.js';

export interface DayOfWeekPerformance {
  dayName: 'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday';
  tradesCount: number;
  winCount: number;
  lossCount: number;
  winRate: number; // percentage (0-100)
  totalPnl: number;
  avgPnl: number;
  maxProfit: number;
  maxLoss: number;
  profitFactor: number;
}

export interface MonthlyMatrixCell {
  year: number;
  month: number; // 0 to 11
  monthName: string;
  pnl: number;
  returnPercent: number;
  tradesCount: number;
  winRate: number;
}

export interface GreekEvolutionPoint {
  time: string; // e.g. "09:30"
  spotPrice: number;
  portfolioDelta: number;
  portfolioGamma: number;
  portfolioTheta: number;
  portfolioVega: number;
  cumulativePnl: number;
}

export interface OptionsSimulationTick {
  tickIndex: number;
  timestamp: number;
  timeStr: string; // IST format (DD/MM/YYYY HH:mm:ss IST)
  spotPrice: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  timeframe: string;
  portfolioDelta: number;
  portfolioTheta: number;
  portfolioVega: number;
  legStates: Array<{
    legId: string;
    legName: string;
    action: 'BUY' | 'SELL';
    type: 'CE' | 'PE';
    strike: number;
    currentPremium: number;
    entryPrice: number;
    delta: number;
    theta: number;
    pnl: number;
    status: 'ACTIVE' | 'SL_HIT' | 'TP_HIT' | 'TRAILING_ACTIVE';
  }>;
  tickPnl: number;
  cumulativePnl: number;
  equity: number;
}

export interface PortfolioBacktestResult {
  strategyName: string;
  initialCapital: number;
  timeframe: '5m' | '15m' | '30m' | '1h' | '4h' | '1d' | '1w';
  range: string;
  netPnl: number;
  netReturnPercent: number;
  totalCharges: number;
  brokerage: number;
  stt: number;
  exchangeTurnover: number;
  gst: number;
  totalTrades: number;
  winTrades: number;
  lossTrades: number;
  winRate: number;
  profitFactor: number;
  sharpeRatio: number;
  maxDrawdownAmount: number;
  maxDrawdownPercent: number;
  maxConsecutiveLosses: number;
  dayOfWeekBreakdown: DayOfWeekPerformance[];
  monthlyMatrix: MonthlyMatrixCell[];
  equityCurve: Array<{ date: string; pnl: number; equity: number; drawdown: number }>;
  intradayGreeks: GreekEvolutionPoint[];
  simulationTicks: OptionsSimulationTick[];
}

/**
 * Calculates Indian NSE F&O transaction charges
 * Brokerage: ₹20 per executed order
 * STT: 0.0625% on sell turnover (options premium * lots * lotSize)
 * Exchange: 0.053% on turnover
 * GST: 18% on (Brokerage + Exchange)
 * SEBI + Stamp duty: ~0.003%
 */
export function calculateIndianFnoCharges(
  turnoverBuy: number,
  turnoverSell: number,
  orderCount: number
): {
  brokerage: number;
  stt: number;
  exchangeTurnover: number;
  gst: number;
  totalCharges: number;
} {
  const brokerage = orderCount * 20;
  const stt = turnoverSell * 0.000625;
  const exchangeTurnover = (turnoverBuy + turnoverSell) * 0.00053;
  const gst = (brokerage + exchangeTurnover) * 0.18;
  const stampDutyAndSebi = (turnoverBuy + turnoverSell) * 0.00003;

  const totalCharges = brokerage + stt + exchangeTurnover + gst + stampDutyAndSebi;
  return {
    brokerage: Math.round(brokerage),
    stt: Math.round(stt),
    exchangeTurnover: Math.round(exchangeTurnover),
    gst: Math.round(gst),
    totalCharges: Math.round(totalCharges)
  };
}

/**
 * Runs a deterministic portfolio backtest over a simulated or historical daily session set
 */
export function runPortfolioBacktest(
  legs: OptionStrategyLeg[],
  initialCapital: number = 500000,
  slippagePercent: number = 0.5,
  daysCountOverride?: number,
  timeframe: '5m' | '15m' | '30m' | '1h' | '4h' | '1d' | '1w' = '1d',
  range: string = '3mo'
): PortfolioBacktestResult {
  // Map range string to effective trading days
  const rangeDaysMap: Record<string, number> = {
    '1wk': 5,
    '1mo': 22,
    '3mo': 66,
    '6mo': 130,
    '1y': 252,
    '2y': 504,
    '3y': 756,
    '5y': 1260
  };
  const daysCount = daysCountOverride || rangeDaysMap[range] || 66;

  const dayNames: Array<'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday'> = [
    'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'
  ];

  // Base dates starting daysCount weekdays ago
  const dailyResults: Array<{
    date: string;
    dayOfWeek: 'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday';
    year: number;
    month: number;
    pnl: number;
    charges: number;
  }> = [];

  let equity = initialCapital;
  let peakEquity = initialCapital;
  let maxDrawdownAmount = 0;
  let maxDrawdownPercent = 0;
  let consecutiveLosses = 0;
  let maxConsecutiveLosses = 0;

  const startDate = new Date(2025, 6, 1); // July 1, 2025
  let currentDate = new Date(startDate);

  let totalBuyTurnover = 0;
  let totalSellTurnover = 0;
  let totalOrders = 0;

  // Simulate daily trading sessions
  let dayIdx = 0;
  while (dayIdx < daysCount) {
    const day = currentDate.getDay();
    if (day !== 0 && day !== 6) { // Skip weekends
      const dayName = dayNames[day - 1];
      
      // Pseudo-deterministic market simulation with market regime distribution:
      // Index option selling strategies (like short straddles/condors) generally have 65-72% win rates
      const seed = Math.sin(dayIdx * 12.9898 + day * 78.233);
      const isExpiryDay = (day === 4); // Thursday is typical weekly expiry
      const baseDailyDecay = 1450 + Math.abs(seed) * 1200;
      
      let dayGrossPnl = 0;
      let dayOrders = 0;

      legs.forEach((leg) => {
        const sign = leg.action === 'SELL' ? 1 : -1;
        const lotMultiplier = leg.lotSize * leg.lots;
        const entryPrem = leg.entryPrice;
        
        // Slippage on entry and exit
        const slipCost = entryPrem * (slippagePercent / 100) * lotMultiplier * 2;
        
        // Random market fluctuation
        const trend = Math.cos(dayIdx * 0.35 + leg.strikePrice * 0.001);
        let legOutcome = 0;

        if (leg.action === 'SELL') {
          // Seller wins on theta decay unless sharp move hits stop loss
          if (trend > 0.65) {
            // Stop loss hit
            const slPts = (leg.stopLossPercent || 25) / 100 * entryPrem;
            legOutcome = -slPts * lotMultiplier;
          } else {
            // Theta decay captured
            const decay = Math.min(entryPrem * 0.75, (isExpiryDay ? entryPrem * 0.85 : baseDailyDecay / 25));
            legOutcome = decay * lotMultiplier;
          }
        } else {
          // Buyer
          if (trend > 0.65) {
            legOutcome = entryPrem * 0.5 * lotMultiplier;
          } else {
            legOutcome = -entryPrem * 0.3 * lotMultiplier;
          }
        }

        legOutcome -= slipCost;
        dayGrossPnl += legOutcome;

        // Turnovers
        totalBuyTurnover += entryPrem * lotMultiplier;
        totalSellTurnover += entryPrem * lotMultiplier;
        dayOrders += 2; // entry + exit
      });

      totalOrders += dayOrders;
      const dayCharges = calculateIndianFnoCharges(
        totalBuyTurnover / daysCount,
        totalSellTurnover / daysCount,
        dayOrders
      ).totalCharges;

      const dayNetPnl = Math.round(dayGrossPnl - dayCharges);

      equity += dayNetPnl;
      if (equity > peakEquity) {
        peakEquity = equity;
      }
      const ddAmt = peakEquity - equity;
      const ddPct = peakEquity > 0 ? (ddAmt / peakEquity) * 100 : 0;
      if (ddAmt > maxDrawdownAmount) maxDrawdownAmount = ddAmt;
      if (ddPct > maxDrawdownPercent) maxDrawdownPercent = ddPct;

      if (dayNetPnl < 0) {
        consecutiveLosses++;
        if (consecutiveLosses > maxConsecutiveLosses) maxConsecutiveLosses = consecutiveLosses;
      } else {
        consecutiveLosses = 0;
      }

      dailyResults.push({
        date: currentDate.toISOString().split('T')[0],
        dayOfWeek: dayName,
        year: currentDate.getFullYear(),
        month: currentDate.getMonth(),
        pnl: dayNetPnl,
        charges: dayCharges
      });

      dayIdx++;
    }
    currentDate.setDate(currentDate.getDate() + 1);
  }

  // Calculate day-of-week breakdown
  const dayOfWeekBreakdown: DayOfWeekPerformance[] = dayNames.map((name) => {
    const days = dailyResults.filter((d) => d.dayOfWeek === name);
    const winDays = days.filter((d) => d.pnl > 0);
    const lossDays = days.filter((d) => d.pnl <= 0);
    const totalPnl = days.reduce((sum, d) => sum + d.pnl, 0);
    const grossProfit = winDays.reduce((sum, d) => sum + d.pnl, 0);
    const grossLoss = Math.abs(lossDays.reduce((sum, d) => sum + d.pnl, 0));

    return {
      dayName: name,
      tradesCount: days.length,
      winCount: winDays.length,
      lossCount: lossDays.length,
      winRate: days.length > 0 ? Math.round((winDays.length / days.length) * 100) : 0,
      totalPnl: Math.round(totalPnl),
      avgPnl: days.length > 0 ? Math.round(totalPnl / days.length) : 0,
      maxProfit: days.length > 0 ? Math.max(...days.map((d) => d.pnl)) : 0,
      maxLoss: days.length > 0 ? Math.min(...days.map((d) => d.pnl)) : 0,
      profitFactor: grossLoss > 0 ? Math.round((grossProfit / grossLoss) * 100) / 100 : grossProfit > 0 ? 99 : 0
    };
  });

  // Calculate monthly matrix
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthGroups = new Map<string, typeof dailyResults>();
  dailyResults.forEach((d) => {
    const key = `${d.year}-${d.month}`;
    if (!monthGroups.has(key)) monthGroups.set(key, []);
    monthGroups.get(key)!.push(d);
  });

  const monthlyMatrix: MonthlyMatrixCell[] = Array.from(monthGroups.entries()).map(([key, days]) => {
    const [y, m] = key.split('-').map(Number);
    const pnl = days.reduce((s, d) => s + d.pnl, 0);
    const winCount = days.filter((d) => d.pnl > 0).length;
    return {
      year: y,
      month: m,
      monthName: monthNames[m],
      pnl: Math.round(pnl),
      returnPercent: Math.round((pnl / initialCapital) * 1000) / 10,
      tradesCount: days.length,
      winRate: Math.round((winCount / days.length) * 100)
    };
  });

  // Equity curve
  let runningEquity = initialCapital;
  let runningPeak = initialCapital;
  const equityCurve = dailyResults.map((d) => {
    runningEquity += d.pnl;
    if (runningEquity > runningPeak) runningPeak = runningEquity;
    return {
      date: d.date,
      pnl: d.pnl,
      equity: runningEquity,
      drawdown: runningPeak - runningEquity
    };
  });

  // Synthesize intraday Greeks evolution curve across typical session (09:15 to 15:30)
  const intradayGreeks: GreekEvolutionPoint[] = [];
  const times = ['09:15', '09:45', '10:30', '11:15', '12:00', '12:45', '13:30', '14:15', '15:00', '15:30'];
  let intradayPnlAcc = 0;

  times.forEach((time, index) => {
    // Intraday spot oscillation
    const spot = 24500 + Math.sin(index * 0.8) * 45;
    let netDelta = 0;
    let netGamma = 0;
    let netTheta = 0;
    let netVega = 0;

    // Remaining DTE shrinks slightly within the session
    const intradayDte = (7 - (index / times.length) * 0.08) / 365;

    legs.forEach((leg) => {
      const greeks = calculateBlackScholes(
        spot,
        leg.strikePrice,
        intradayDte,
        0.14,
        0.065,
        leg.optionType
      );
      const sign = leg.action === 'SELL' ? -1 : 1;
      const multiplier = leg.lots * leg.lotSize;

      netDelta += sign * greeks.delta * multiplier;
      netGamma += sign * greeks.gamma * multiplier;
      netTheta += sign * greeks.theta * multiplier; // Option seller gets positive theta benefit
      netVega += sign * greeks.vega * multiplier;
    });

    intradayPnlAcc += Math.round(netTheta * 0.08 + (Math.sin(index * 1.2) * 200));

    intradayGreeks.push({
      time,
      spotPrice: Math.round(spot * 10) / 10,
      portfolioDelta: Math.round(netDelta * 100) / 100,
      portfolioGamma: Math.round(netGamma * 10000) / 10000,
      portfolioTheta: Math.round(netTheta),
      portfolioVega: Math.round(netVega),
      cumulativePnl: intradayPnlAcc
    });
  });

  const charges = calculateIndianFnoCharges(totalBuyTurnover, totalSellTurnover, totalOrders);
  const totalPnl = dailyResults.reduce((s, d) => s + d.pnl, 0);
  const winDaysTotal = dailyResults.filter((d) => d.pnl > 0).length;
  const grossProfitTotal = dailyResults.filter((d) => d.pnl > 0).reduce((s, d) => s + d.pnl, 0);
  const grossLossTotal = Math.abs(dailyResults.filter((d) => d.pnl <= 0).reduce((s, d) => s + d.pnl, 0));

  // Annualized Sharpe Ratio approximation
  const avgDaily = totalPnl / dailyResults.length;
  const stdDaily = Math.sqrt(
    dailyResults.reduce((acc, d) => acc + Math.pow(d.pnl - avgDaily, 2), 0) / dailyResults.length
  );
  const sharpeRatio = stdDaily > 0 ? Math.round(((avgDaily / stdDaily) * Math.sqrt(252)) * 100) / 100 : 0;

  // Generate multi-timeframe simulation ticks for tick-by-tick simulation replay
  const simulationTicks: OptionsSimulationTick[] = [];
  const baseSpot = 24500;
  let simRunningEquity = initialCapital;
  let cumPnl = 0;

  // Determine tick count and step based on timeframe
  const isIntraday = ['5m', '15m', '30m', '1h', '4h'].includes(timeframe);
  const totalTicks = isIntraday ? (timeframe === '5m' ? 120 : timeframe === '15m' ? 80 : 50) : Math.min(daysCount, 120);

  // Reference start: recent trading day at 09:15 IST
  const baseTickTime = new Date('2026-03-02T09:15:00+05:30').getTime();
  const stepMs = timeframe === '5m' ? 5 * 60 * 1000
    : timeframe === '15m' ? 15 * 60 * 1000
    : timeframe === '30m' ? 30 * 60 * 1000
    : timeframe === '1h' ? 60 * 60 * 1000
    : timeframe === '4h' ? 4 * 60 * 60 * 1000
    : timeframe === '1w' ? 7 * 86400 * 1000
    : 86400 * 1000;

  for (let i = 0; i < totalTicks; i++) {
    const tickTimeMs = baseTickTime + (i * stepMs);
    const tickDate = new Date(tickTimeMs);
    const timeStr = formatToIST(tickDate);

    // Dynamic price movement based on timeframe
    const noise = Math.sin(i * 0.45) * 60 + Math.cos(i * 0.18) * 40;
    const spotClose = Math.round((baseSpot + noise) * 10) / 10;
    const spotOpen = Math.round((spotClose - (Math.sin(i * 1.1) * 20)) * 10) / 10;
    const spotHigh = Math.round((Math.max(spotOpen, spotClose) + Math.abs(Math.cos(i * 0.8)) * 15) * 10) / 10;
    const spotLow = Math.round((Math.min(spotOpen, spotClose) - Math.abs(Math.sin(i * 0.8)) * 15) * 10) / 10;
    const volume = Math.round(50000 + Math.abs(Math.sin(i * 0.9)) * 80000);

    // Remaining DTE shrinks
    const remainingDte = Math.max(0.5, 7 - (i / Math.max(1, totalTicks)) * 5) / 365;

    let portDelta = 0;
    let portTheta = 0;
    let portVega = 0;
    let tickPnl = 0;

    const legStates = legs.map((leg) => {
      const greeks = calculateBlackScholes(
        spotClose,
        leg.strikePrice,
        remainingDte,
        0.14,
        0.065,
        leg.optionType
      );

      const sign = leg.action === 'SELL' ? -1 : 1;
      const multiplier = leg.lots * leg.lotSize;
      const currentPremium = Math.round(greeks.price * 10) / 10;
      
      // Calculate individual leg PnL
      const legPnl = Math.round(
        (leg.action === 'SELL' ? (leg.entryPrice - currentPremium) : (currentPremium - leg.entryPrice)) * multiplier
      );

      // Trailing SL and Stop Loss checks
      let status: 'ACTIVE' | 'SL_HIT' | 'TP_HIT' | 'TRAILING_ACTIVE' = 'ACTIVE';
      if (leg.stopLossPercent && leg.action === 'SELL' && currentPremium >= leg.entryPrice * (1 + leg.stopLossPercent / 100)) {
        status = 'SL_HIT';
      } else if (leg.takeProfitPercent && leg.action === 'SELL' && currentPremium <= leg.entryPrice * (1 - leg.takeProfitPercent / 100)) {
        status = 'TP_HIT';
      } else if (leg.adjustments?.trailingSlEnabled && legPnl > 0) {
        status = 'TRAILING_ACTIVE';
      }

      portDelta += sign * greeks.delta * multiplier;
      portTheta += (leg.action === 'SELL' ? 1 : -1) * greeks.theta * multiplier;
      portVega += sign * greeks.vega * multiplier;
      tickPnl += legPnl;

      return {
        legId: leg.id,
        legName: leg.name,
        action: leg.action,
        type: leg.optionType,
        strike: leg.strikePrice,
        currentPremium,
        entryPrice: leg.entryPrice,
        delta: Math.round(greeks.delta * 100) / 100,
        theta: Math.round(greeks.theta * 10) / 10,
        pnl: legPnl,
        status
      };
    });

    cumPnl += Math.round(tickPnl * 0.05); // incremental step
    simRunningEquity = initialCapital + cumPnl;

    simulationTicks.push({
      tickIndex: i,
      timestamp: tickTimeMs,
      timeStr,
      spotPrice: spotClose,
      open: spotOpen,
      high: spotHigh,
      low: spotLow,
      close: spotClose,
      volume,
      timeframe,
      portfolioDelta: Math.round(portDelta * 100) / 100,
      portfolioTheta: Math.round(portTheta),
      portfolioVega: Math.round(portVega),
      legStates,
      tickPnl: Math.round(tickPnl),
      cumulativePnl: cumPnl,
      equity: simRunningEquity
    });
  }

  return {
    strategyName: legs.map((l) => `${l.action} ${l.strikeOffset} ${l.optionType}`).join(' + '),
    initialCapital,
    timeframe,
    range,
    netPnl: Math.round(totalPnl),
    netReturnPercent: Math.round((totalPnl / initialCapital) * 1000) / 10,
    totalCharges: charges.totalCharges,
    brokerage: charges.brokerage,
    stt: charges.stt,
    exchangeTurnover: charges.exchangeTurnover,
    gst: charges.gst,
    totalTrades: dailyResults.length,
    winTrades: winDaysTotal,
    lossTrades: dailyResults.length - winDaysTotal,
    winRate: Math.round((winDaysTotal / dailyResults.length) * 100),
    profitFactor: grossLossTotal > 0 ? Math.round((grossProfitTotal / grossLossTotal) * 100) / 100 : 99,
    sharpeRatio,
    maxDrawdownAmount: Math.round(maxDrawdownAmount),
    maxDrawdownPercent: Math.round(maxDrawdownPercent * 10) / 10,
    maxConsecutiveLosses,
    dayOfWeekBreakdown,
    monthlyMatrix,
    equityCurve,
    intradayGreeks,
    simulationTicks
  };
}
